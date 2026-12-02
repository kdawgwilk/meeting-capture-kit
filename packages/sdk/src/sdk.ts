import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getNativeCapabilities, type NativeCapabilities } from '@meeting-capture-kit/native';
import { StubNativeBridge, type NativeBridge } from './bridge/native-bridge.js';
import { MeetingCaptureError } from './errors.js';
import type {
  TranscriptionProvider,
  TranscriptionStream,
} from './providers/transcription.js';
import type {
  MeetingWindow,
  Participant,
  PermissionStateMap,
  PermissionStatus,
  PermissionType,
  RecordingSession,
  SdkEventListener,
  SdkEventMap,
  SdkEventName,
  StartRecordingOptions,
} from './types.js';

export interface MeetingCaptureSdkConfig {
  /** Custom OS-native capture bridge (defaults to StubNativeBridge until v1 native engine is wired). */
  nativeBridge?: NativeBridge;
  /** Optional pluggable real-time transcription provider. */
  transcriptionProvider?: TranscriptionProvider;
  /** Default sample rate in Hz for captured PCM audio streams. */
  sampleRate?: number;
  /** Default audio channels for captured PCM audio streams. */
  channels?: number;
  /** Optional language hint (BCP-47, e.g. 'en-US') passed to transcription providers. */
  language?: string;
}

const DEFAULT_SAMPLE_RATE = 16_000;
const DEFAULT_CHANNELS = 1;

export class MeetingCaptureSdk {
  private readonly emitter = new EventEmitter();
  private initialized = false;
  private bridge: NativeBridge = new StubNativeBridge();
  private transcriptionProvider?: TranscriptionProvider;
  private sampleRate = DEFAULT_SAMPLE_RATE;
  private channels = DEFAULT_CHANNELS;
  private language?: string;

  private readonly detectedMeetings = new Map<string, MeetingWindow>();
  private readonly sessions = new Map<string, RecordingSession>();
  private readonly transcriptionStreams = new Map<string, TranscriptionStream>();
  private readonly activeSpeakers = new Map<string, Participant>();

  async init(config: MeetingCaptureSdkConfig = {}): Promise<void> {
    if (this.initialized) {
      throw new MeetingCaptureError(
        'ALREADY_INITIALIZED',
        'MeetingCaptureSdk has already been initialized.'
      );
    }

    this.bridge = config.nativeBridge ?? new StubNativeBridge();
    this.transcriptionProvider = config.transcriptionProvider;
    this.sampleRate = config.sampleRate ?? DEFAULT_SAMPLE_RATE;
    this.channels = config.channels ?? DEFAULT_CHANNELS;
    this.language = config.language;

    await this.bridge.start({
      onMeetingDetected: (window) => {
        this.detectedMeetings.set(window.windowId, window);
        this.emit('meeting-detected', { window });
      },
      onMeetingUpdated: (window) => {
        this.detectedMeetings.set(window.windowId, window);
        this.emit('meeting-updated', { window });
      },
      onMeetingClosed: (windowId) => {
        this.detectedMeetings.delete(windowId);
        this.activeSpeakers.delete(windowId);
        this.emit('meeting-closed', { windowId });
      },
      onSpeakerEvent: (event) => {
        if (event.type === 'started-speaking') {
          this.activeSpeakers.set(event.windowId, event.participant);
        } else if (
          event.type === 'stopped-speaking' &&
          this.activeSpeakers.get(event.windowId)?.id === event.participant.id
        ) {
          this.activeSpeakers.delete(event.windowId);
        }
        this.emit('speaker-event', event);
      },
      onAudioChunk: (chunk) => {
        this.emit('audio-chunk', chunk);
        const stream = this.transcriptionStreams.get(chunk.windowId);
        if (stream) {
          stream.pushAudio(chunk);
        }
      },
      onError: (error, windowId) => {
        this.emit('error', {
          code: 'NATIVE_BRIDGE_ERROR',
          message: error.message,
          windowId,
          cause: error,
        });
      },
    });

    this.initialized = true;
  }

  async shutdown(): Promise<void> {
    if (!this.initialized) {
      return;
    }

    for (const windowId of [...this.sessions.keys()]) {
      await this.stopRecording(windowId);
    }

    await this.bridge.stop();
    this.detectedMeetings.clear();
    this.activeSpeakers.clear();
    this.initialized = false;
  }

  getCapabilities(): NativeCapabilities {
    return getNativeCapabilities();
  }

  getDetectedMeetings(): MeetingWindow[] {
    return [...this.detectedMeetings.values()];
  }

  getActiveRecordings(): RecordingSession[] {
    return [...this.sessions.values()];
  }

  async checkPermissions(): Promise<PermissionStateMap> {
    this.assertInitialized();
    const permissions = await this.bridge.checkPermissions();
    this.emit('permissions-updated', { permissions });
    return permissions;
  }

  async requestPermission(
    permission: PermissionType
  ): Promise<PermissionStatus> {
    this.assertInitialized();
    const status = await this.bridge.requestPermission(permission);
    const permissions = await this.bridge.checkPermissions();
    this.emit('permissions-updated', { permissions });
    return status;
  }

  /**
   * Prepare an ad-hoc desktop audio capture window (outside a detected meeting app).
   */
  prepareDesktopAudioRecording(title = 'Desktop Audio'): MeetingWindow {
    this.assertInitialized();
    const window: MeetingWindow = {
      windowId: `desktop-audio-${randomUUID()}`,
      platform: 'desktop-audio',
      title,
      appName: 'System Audio',
      detectedAt: Date.now(),
    };
    this.detectedMeetings.set(window.windowId, window);
    this.emit('meeting-detected', { window });
    return window;
  }

  async startRecording(
    options: StartRecordingOptions
  ): Promise<RecordingSession> {
    this.assertInitialized();

    const existing = this.sessions.get(options.windowId);
    if (existing && existing.status !== 'stopped') {
      throw new MeetingCaptureError(
        'ALREADY_RECORDING',
        `Window "${options.windowId}" is already being recorded.`
      );
    }

    const meeting = this.detectedMeetings.get(options.windowId);
    const session: RecordingSession = {
      id: randomUUID(),
      windowId: options.windowId,
      platform: meeting?.platform ?? 'unknown',
      status: 'recording',
      startedAt: Date.now(),
      outputPath: options.outputPath,
    };

    const shouldTranscribe =
      options.enableRealtimeTranscription !== false &&
      Boolean(this.transcriptionProvider);

    if (shouldTranscribe && this.transcriptionProvider) {
      const stream = await this.transcriptionProvider.createStream({
        windowId: options.windowId,
        sampleRate: this.sampleRate,
        channels: this.channels,
        language: this.language,
        onTranscript: (event) => {
          const enriched =
            event.speaker ?? this.activeSpeakers.get(options.windowId)
              ? {
                  ...event,
                  speaker:
                    event.speaker ?? this.activeSpeakers.get(options.windowId),
                }
              : event;
          this.emit('transcript', enriched);
        },
        onError: (error) => {
          this.emit('error', {
            code: 'TRANSCRIPTION_ERROR',
            message: error.message,
            windowId: options.windowId,
            cause: error,
          });
        },
      });
      this.transcriptionStreams.set(options.windowId, stream);
    }

    await this.bridge.startCapture(options);
    this.sessions.set(options.windowId, session);
    this.emit('recording-started', { session: { ...session } });
    return { ...session };
  }

  async pauseRecording(windowId: string): Promise<RecordingSession> {
    this.assertInitialized();
    const session = this.getRequiredSession(windowId);
    if (session.status !== 'recording') {
      throw new MeetingCaptureError(
        'INVALID_STATE',
        `Cannot pause recording for "${windowId}" in status "${session.status}".`
      );
    }

    await this.bridge.pauseCapture(windowId);
    session.status = 'paused';
    session.pausedAt = Date.now();
    this.emit('recording-paused', { session: { ...session } });
    return { ...session };
  }

  async resumeRecording(windowId: string): Promise<RecordingSession> {
    this.assertInitialized();
    const session = this.getRequiredSession(windowId);
    if (session.status !== 'paused') {
      throw new MeetingCaptureError(
        'INVALID_STATE',
        `Cannot resume recording for "${windowId}" in status "${session.status}".`
      );
    }

    await this.bridge.resumeCapture(windowId);
    session.status = 'recording';
    session.pausedAt = undefined;
    this.emit('recording-resumed', { session: { ...session } });
    return { ...session };
  }

  async stopRecording(windowId: string): Promise<RecordingSession> {
    this.assertInitialized();
    const session = this.getRequiredSession(windowId);

    await this.bridge.stopCapture(windowId);

    const stream = this.transcriptionStreams.get(windowId);
    if (stream) {
      this.transcriptionStreams.delete(windowId);
      await stream.close();
    }

    session.status = 'stopped';
    session.stoppedAt = Date.now();
    this.sessions.delete(windowId);
    this.emit('recording-stopped', { session: { ...session } });
    return { ...session };
  }

  on<K extends SdkEventName>(event: K, listener: SdkEventListener<K>): this {
    this.emitter.on(event, listener);
    return this;
  }

  once<K extends SdkEventName>(event: K, listener: SdkEventListener<K>): this {
    this.emitter.once(event, listener);
    return this;
  }

  off<K extends SdkEventName>(event: K, listener: SdkEventListener<K>): this {
    this.emitter.off(event, listener);
    return this;
  }

  /** Alias matching Recall.ai Desktop SDK ergonomics. */
  addEventListener<K extends SdkEventName>(
    event: K,
    listener: SdkEventListener<K>
  ): this {
    return this.on(event, listener);
  }

  /** Alias matching Recall.ai Desktop SDK ergonomics. */
  removeEventListener<K extends SdkEventName>(
    event: K,
    listener: SdkEventListener<K>
  ): this {
    return this.off(event, listener);
  }

  private emit<K extends SdkEventName>(
    event: K,
    payload: SdkEventMap[K]
  ): void {
    this.emitter.emit(event, payload);
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new MeetingCaptureError(
        'NOT_INITIALIZED',
        'MeetingCaptureSdk must be initialized with init() before use.'
      );
    }
  }

  private getRequiredSession(windowId: string): RecordingSession {
    const session = this.sessions.get(windowId);
    if (!session) {
      throw new MeetingCaptureError(
        'SESSION_NOT_FOUND',
        `No active recording session found for window "${windowId}".`
      );
    }
    return session;
  }
}

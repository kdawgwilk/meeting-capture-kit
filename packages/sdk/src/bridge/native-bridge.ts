import type {
  AudioChunkEvent,
  MeetingWindow,
  PermissionStateMap,
  PermissionStatus,
  PermissionType,
  SpeakerEvent,
  StartRecordingOptions,
} from '../types.js';

export interface NativeBridgeCallbacks {
  onMeetingDetected: (window: MeetingWindow) => void;
  onMeetingUpdated: (window: MeetingWindow) => void;
  onMeetingClosed: (windowId: string) => void;
  onSpeakerEvent: (event: SpeakerEvent) => void;
  onAudioChunk: (chunk: AudioChunkEvent) => void;
  onError: (error: Error, windowId?: string) => void;
}

/**
 * Abstraction over the OS-native capture, meeting-window detection,
 * and accessibility/speaker-tracking backend.
 */
export interface NativeBridge {
  start(callbacks: NativeBridgeCallbacks): Promise<void>;
  stop(): Promise<void>;
  checkPermissions(): Promise<PermissionStateMap>;
  requestPermission(permission: PermissionType): Promise<PermissionStatus>;
  startCapture(options: StartRecordingOptions): Promise<void>;
  pauseCapture(windowId: string): Promise<void>;
  resumeCapture(windowId: string): Promise<void>;
  stopCapture(windowId: string): Promise<void>;
}

/**
 * Default in-memory stub bridge used before OS-native engines are wired up
 * and for unit testing / local UI prototyping.
 */
export class StubNativeBridge implements NativeBridge {
  private callbacks: NativeBridgeCallbacks | null = null;
  private permissions: PermissionStateMap = {
    microphone: 'not-determined',
    'screen-capture': 'not-determined',
    accessibility: 'not-determined',
  };

  async start(callbacks: NativeBridgeCallbacks): Promise<void> {
    this.callbacks = callbacks;
  }

  async stop(): Promise<void> {
    this.callbacks = null;
  }

  async checkPermissions(): Promise<PermissionStateMap> {
    return { ...this.permissions };
  }

  async requestPermission(
    permission: PermissionType
  ): Promise<PermissionStatus> {
    this.permissions[permission] = 'granted';
    return this.permissions[permission];
  }

  async startCapture(_options: StartRecordingOptions): Promise<void> {
    // No-op in stub bridge; OS-native capture will be implemented in v1.
  }

  async pauseCapture(_windowId: string): Promise<void> {
    // No-op in stub bridge.
  }

  async resumeCapture(_windowId: string): Promise<void> {
    // No-op in stub bridge.
  }

  async stopCapture(_windowId: string): Promise<void> {
    // No-op in stub bridge.
  }

  /** Helper for tests and local prototyping to simulate native events. */
  emitSimulatedMeeting(window: MeetingWindow): void {
    this.callbacks?.onMeetingDetected(window);
  }

  emitSimulatedSpeakerEvent(event: SpeakerEvent): void {
    this.callbacks?.onSpeakerEvent(event);
  }

  emitSimulatedAudioChunk(chunk: AudioChunkEvent): void {
    this.callbacks?.onAudioChunk(chunk);
  }
}

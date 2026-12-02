import { describe, expect, it, vi } from 'vitest';
import {
  MeetingCaptureError,
  MeetingCaptureSdk,
  StubNativeBridge,
  type AudioChunkEvent,
  type TranscriptionProvider,
  type TranscriptEvent,
} from './index.js';

describe('MeetingCaptureSdk', () => {
  it('throws NOT_INITIALIZED when called before init()', async () => {
    const sdk = new MeetingCaptureSdk();
    await expect(sdk.checkPermissions()).rejects.toMatchObject({
      code: 'NOT_INITIALIZED',
    } satisfies Partial<MeetingCaptureError>);
  });

  it('tracks detected meetings and full recording lifecycle', async () => {
    const bridge = new StubNativeBridge();
    const sdk = new MeetingCaptureSdk();
    await sdk.init({ nativeBridge: bridge });

    const detected = vi.fn();
    const started = vi.fn();
    const paused = vi.fn();
    const resumed = vi.fn();
    const stopped = vi.fn();

    sdk.on('meeting-detected', detected);
    sdk.on('recording-started', started);
    sdk.on('recording-paused', paused);
    sdk.on('recording-resumed', resumed);
    sdk.on('recording-stopped', stopped);

    bridge.emitSimulatedMeeting({
      windowId: 'win-meet-1',
      platform: 'google-meet',
      title: 'Weekly Sync - Google Meet',
      url: 'https://meet.google.com/abc-defg-hij',
      appName: 'Google Chrome',
      detectedAt: Date.now(),
    });

    expect(detected).toHaveBeenCalledTimes(1);
    expect(sdk.getDetectedMeetings()).toHaveLength(1);

    const session = await sdk.startRecording({ windowId: 'win-meet-1' });
    expect(session.status).toBe('recording');
    expect(session.platform).toBe('google-meet');
    expect(started).toHaveBeenCalledTimes(1);

    const pausedSession = await sdk.pauseRecording('win-meet-1');
    expect(pausedSession.status).toBe('paused');
    expect(paused).toHaveBeenCalledTimes(1);

    const resumedSession = await sdk.resumeRecording('win-meet-1');
    expect(resumedSession.status).toBe('recording');
    expect(resumed).toHaveBeenCalledTimes(1);

    const stoppedSession = await sdk.stopRecording('win-meet-1');
    expect(stoppedSession.status).toBe('stopped');
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(sdk.getActiveRecordings()).toHaveLength(0);

    await sdk.shutdown();
  });

  it('routes audio chunks to transcription provider and attaches active speaker', async () => {
    const bridge = new StubNativeBridge();
    const receivedChunks: AudioChunkEvent[] = [];

    const mockProvider: TranscriptionProvider = {
      name: 'mock-stt',
      async createStream(options) {
        return {
          pushAudio(chunk) {
            receivedChunks.push(chunk);
            options.onTranscript({
              windowId: options.windowId,
              text: 'Hello everyone',
              isFinal: true,
              timestamp: Date.now(),
            });
          },
          async close() {},
        };
      },
    };

    const sdk = new MeetingCaptureSdk();
    await sdk.init({
      nativeBridge: bridge,
      transcriptionProvider: mockProvider,
    });

    const transcripts: TranscriptEvent[] = [];
    sdk.addEventListener('transcript', (evt) => transcripts.push(evt));

    const desktopWindow = sdk.prepareDesktopAudioRecording('Zoom Standup');
    await sdk.startRecording({ windowId: desktopWindow.windowId });

    bridge.emitSimulatedSpeakerEvent({
      windowId: desktopWindow.windowId,
      participant: { id: 'p1', name: 'Alice', isSpeaking: true },
      type: 'started-speaking',
      timestamp: Date.now(),
    });

    bridge.emitSimulatedAudioChunk({
      windowId: desktopWindow.windowId,
      source: 'mixed',
      sampleRate: 16_000,
      channels: 1,
      pcm: new Uint8Array([1, 2, 3, 4]),
      timestamp: Date.now(),
    });

    expect(receivedChunks).toHaveLength(1);
    expect(transcripts).toHaveLength(1);
    expect(transcripts[0]?.text).toBe('Hello everyone');
    expect(transcripts[0]?.speaker?.name).toBe('Alice');

    await sdk.shutdown();
  });
});

export type MeetingPlatform =
  | 'google-meet'
  | 'zoom'
  | 'microsoft-teams'
  | 'slack-huddle'
  | 'desktop-audio'
  | 'unknown';

export type PermissionType = 'microphone' | 'screen-capture' | 'accessibility';

export type PermissionStatus =
  | 'granted'
  | 'denied'
  | 'not-determined'
  | 'restricted';

export type PermissionStateMap = Record<PermissionType, PermissionStatus>;

export interface MeetingWindow {
  windowId: string;
  platform: MeetingPlatform;
  title: string;
  url?: string;
  appName: string;
  pid?: number;
  detectedAt: number;
}

export interface Participant {
  id: string;
  name: string;
  isLocal?: boolean;
  isHost?: boolean;
  isSpeaking?: boolean;
}

export type SpeakerEventType =
  | 'started-speaking'
  | 'stopped-speaking'
  | 'joined'
  | 'left';

export interface SpeakerEvent {
  windowId: string;
  participant: Participant;
  type: SpeakerEventType;
  timestamp: number;
}

export type AudioSource = 'microphone' | 'system' | 'mixed';

export interface AudioChunkEvent {
  windowId: string;
  source: AudioSource;
  sampleRate: number;
  channels: number;
  /** Signed 16-bit little-endian PCM bytes */
  pcm: Uint8Array;
  timestamp: number;
}

export interface TranscriptWord {
  word: string;
  startMs: number;
  endMs: number;
  confidence?: number;
}

export interface TranscriptEvent {
  windowId: string;
  speaker?: Participant;
  text: string;
  isFinal: boolean;
  confidence?: number;
  startMs?: number;
  endMs?: number;
  words?: TranscriptWord[];
  timestamp: number;
}

export type RecordingStatus = 'recording' | 'paused' | 'stopped';

export interface RecordingSession {
  id: string;
  windowId: string;
  platform: MeetingPlatform;
  status: RecordingStatus;
  startedAt: number;
  pausedAt?: number;
  stoppedAt?: number;
  outputPath?: string;
}

export interface StartRecordingOptions {
  windowId: string;
  outputPath?: string;
  captureMicrophone?: boolean;
  captureSystemAudio?: boolean;
  enableRealtimeTranscription?: boolean;
}

export interface SdkErrorEvent {
  code: string;
  message: string;
  windowId?: string;
  cause?: unknown;
}

export interface SdkEventMap {
  'meeting-detected': { window: MeetingWindow };
  'meeting-updated': { window: MeetingWindow };
  'meeting-closed': { windowId: string };
  'permissions-updated': { permissions: PermissionStateMap };
  'recording-started': { session: RecordingSession };
  'recording-paused': { session: RecordingSession };
  'recording-resumed': { session: RecordingSession };
  'recording-stopped': { session: RecordingSession };
  'speaker-event': SpeakerEvent;
  transcript: TranscriptEvent;
  'audio-chunk': AudioChunkEvent;
  error: SdkErrorEvent;
}

export type SdkEventName = keyof SdkEventMap;
export type SdkEventListener<K extends SdkEventName> = (
  event: SdkEventMap[K]
) => void;

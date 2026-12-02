export {
  MeetingCaptureSdk,
  type MeetingCaptureSdkConfig,
} from './sdk.js';
export {
  MeetingCaptureError,
  type MeetingCaptureErrorCode,
} from './errors.js';
export {
  StubNativeBridge,
  type NativeBridge,
  type NativeBridgeCallbacks,
} from './bridge/native-bridge.js';
export type {
  TranscriptionProvider,
  TranscriptionSessionOptions,
  TranscriptionStream,
} from './providers/transcription.js';
export type {
  AudioChunkEvent,
  AudioSource,
  MeetingPlatform,
  MeetingWindow,
  Participant,
  PermissionStateMap,
  PermissionStatus,
  PermissionType,
  RecordingSession,
  RecordingStatus,
  SdkErrorEvent,
  SdkEventListener,
  SdkEventMap,
  SdkEventName,
  SpeakerEvent,
  SpeakerEventType,
  StartRecordingOptions,
  TranscriptEvent,
  TranscriptWord,
} from './types.js';

import { MeetingCaptureSdk } from './sdk.js';

export function createMeetingCaptureSdk(): MeetingCaptureSdk {
  return new MeetingCaptureSdk();
}

export const meetingCaptureSdk = new MeetingCaptureSdk();

export type MeetingCaptureErrorCode =
  | 'NOT_INITIALIZED'
  | 'ALREADY_INITIALIZED'
  | 'PERMISSION_DENIED'
  | 'SESSION_NOT_FOUND'
  | 'ALREADY_RECORDING'
  | 'INVALID_STATE'
  | 'NATIVE_BRIDGE_UNAVAILABLE'
  | 'TRANSCRIPTION_ERROR'
  | 'NOT_IMPLEMENTED';

export class MeetingCaptureError extends Error {
  readonly code: MeetingCaptureErrorCode;
  readonly cause?: unknown;

  constructor(
    code: MeetingCaptureErrorCode,
    message: string,
    cause?: unknown
  ) {
    super(message);
    this.name = 'MeetingCaptureError';
    this.code = code;
    this.cause = cause;
  }
}

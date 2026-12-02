import type { AudioChunkEvent, TranscriptEvent } from '../types.js';

export interface TranscriptionStream {
  /** Feed a raw PCM audio chunk into the realtime transcription stream. */
  pushAudio(chunk: AudioChunkEvent): void;
  /** Flush and close the transcription stream. */
  close(): Promise<void>;
}

export interface TranscriptionSessionOptions {
  windowId: string;
  sampleRate: number;
  channels: number;
  language?: string;
  onTranscript: (event: TranscriptEvent) => void;
  onError: (error: Error) => void;
}

/**
 * Pluggable real-time transcription provider contract.
 * Implement this interface to connect local (e.g., whisper.cpp) or cloud
 * (e.g., Deepgram, AssemblyAI) speech-to-text backends.
 */
export interface TranscriptionProvider {
  readonly name: string;
  createStream(options: TranscriptionSessionOptions): Promise<TranscriptionStream>;
}

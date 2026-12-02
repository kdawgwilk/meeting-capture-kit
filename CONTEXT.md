# meeting-capture-kit

An open-source, privacy-first Electron desktop recording SDK for macOS Apple Silicon that captures meeting audio, speaker events, and local real-time transcripts without joining calls as a visible bot.

## Language

**Meeting Window**:
A detected desktop app window, browser tab/window, or ad-hoc desktop audio target representing a call that can be recorded.
_Avoid_: Call, Room, Tab, Source

**Recording Session**:
A capture lifecycle bound to a single Meeting Window (`recording`, `paused`, or `stopped`) that emits dual-track audio streams, speaker events, transcripts, and optional local audio files.
_Avoid_: Job, Bot, Capture run

**Local Participant**:
The user running the host Electron application, whose speech is captured directly from the `microphone` audio track.
_Avoid_: Host, Self, User

**Remote Participant**:
Any other person in the meeting whose speech arrives on the `system` audio track, identified via Accessibility active-speaker detection when available and falling back to an unattributed Remote speaker otherwise.
_Avoid_: Guest, Attendee, Peer

**Speaker Event**:
A timestamped change in meeting participation or speaking state (`started-speaking`, `stopped-speaking`, `joined`, `left`) observed for a Meeting Window.
_Avoid_: Presence event, Diarization signal

**Native Bridge**:
The OS-native boundary that manages macOS permissions, meeting-window detection, Accessibility speaker inspection, and raw audio capture.
_Avoid_: Daemon, Driver, Plugin

**Transcription Provider**:
A pluggable speech-to-text adapter (local or remote) that consumes captured PCM audio chunks and emits partial and final transcript events.
_Avoid_: STT engine, Model runner, Worker

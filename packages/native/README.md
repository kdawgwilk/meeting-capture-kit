# @meeting-capture-kit/native

Native OS bindings / helper binaries for `meeting-capture-kit`.

## Planned Native Targets (v1+)

- **macOS (`darwin`)**:
  - System + per-app audio capture via ScreenCaptureKit / CoreAudio Process Tap
  - Microphone capture via AVAudioEngine / CoreAudio
  - Meeting window & active speaker inspection via Accessibility (AXUIElement) / CGWindowList
- **Windows (`win32`)**:
  - System + per-process loopback audio capture via WASAPI
  - Meeting window & participant inspection via UI Automation (UIA)

Currently stubbed as a TypeScript placeholder while finalizing the v1 native architecture.

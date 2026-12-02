# meeting-capture-kit

> An open-source Electron desktop recording SDK for building bot-free meeting recorders (Google Meet, Zoom, Microsoft Teams, and more) with speaker events and real-time transcription.

`meeting-capture-kit` is an open-source alternative to proprietary desktop recording SDKs (like Recall.ai's Desktop Recording SDK). It runs locally inside your Electron app, giving you direct access to meeting detection, system + microphone audio capture, participant/speaker events, and pluggable real-time transcription — without joining calls as a visible meeting bot and without vendor lock-in.

> **Status:** Early boilerplate / v1 planning phase. Core TypeScript SDK types, lifecycle API, and workspace structure are scaffolded; native OS capture engines and platform detectors are being planned for v1.

## Goals

- **Bot-free desktop capture:** Record meetings directly from the user's machine with zero visible bots in the call.
- **Meeting detection:** Automatically detect active Google Meet, Zoom, Microsoft Teams, and ad-hoc desktop audio sessions.
- **Speaker & participant events:** Hook into active speaker changes, participant joins/leaves, and meeting metadata updates.
- **Real-time transcription:** Stream audio to any speech-to-text provider (local Whisper, Deepgram, AssemblyAI, or custom) with speaker attribution.
- **Raw media hooks:** Access separate microphone and system audio PCM streams or save recordings locally / upload to your own backend.
- **Electron-first ergonomics:** Strongly typed event-driven API designed for Electron main processes with clean IPC forwarding to renderers.

## Planned API Preview

```ts
import { MeetingCaptureSdk } from 'meeting-capture-kit';

const sdk = new MeetingCaptureSdk();

await sdk.init({
  // Pluggable native bridge and transcription provider
});

await sdk.requestPermission('microphone');
await sdk.requestPermission('screen-capture');
await sdk.requestPermission('accessibility');

sdk.on('meeting-detected', async ({ window }) => {
  console.log(`Detected ${window.platform}: ${window.title}`);
  await sdk.startRecording({ windowId: window.windowId });
});

sdk.on('speaker-event', ({ participant, type }) => {
  console.log(`${participant.name}: ${type}`);
});

sdk.on('transcript', ({ speaker, text, isFinal }) => {
  if (isFinal) {
    console.log(`[${speaker?.name ?? 'Unknown'}]: ${text}`);
  }
});
```

## Monorepo Structure

```text
meeting-capture-kit/
├── packages/
│   ├── sdk/                   # Core TypeScript SDK (`meeting-capture-kit`)
│   └── native/                # OS-native capture & detection bridge (`@meeting-capture-kit/native`)
├── examples/
│   └── electron-recorder/     # Minimal Electron app demonstrating SDK usage
└── .github/workflows/         # CI verification
```

## Development

Requires **Node.js >= 20** and **pnpm >= 10**.

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Typecheck workspace
pnpm typecheck

# Run tests
pnpm test
```

## License

[MIT](./LICENSE)

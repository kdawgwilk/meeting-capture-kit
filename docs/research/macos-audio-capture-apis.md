# macOS 14.2+ Audio Capture APIs and Screenshare Seam

This report evaluates native macOS 14.2+ audio capture APIs, TCC privacy behavior, acoustic echo cancellation (AEC), audio format and clock synchronization guarantees, and the post-v1 screenshare capture seam for `meeting-capture-kit` (Apple Silicon, macOS 14.2+, audio-only v1).

---

## 1. CoreAudio Process Tap vs. `ScreenCaptureKit`

### 1.1 System & Per-Process Audio Capture

| Capability | CoreAudio Process Tap (`AudioHardwareCreateProcessTap` / `CATapDescription`) | `ScreenCaptureKit` (`SCStream` / `SCStreamConfiguration` / `SCContentFilter`) |
|---|---|---|
| **Minimum macOS** | macOS 14.2 (`CoreAudio/AudioHardwareTapping.h`) | Video: macOS 12.3; System audio: macOS 13.0; Mic: macOS 15.0 (`ScreenCaptureKit/SCStream.h`) |
| **Full system audio** | `initStereoGlobalTapButExcludeProcesses:` / `initMonoGlobalTapButExcludeProcesses:` with `[]` | `SCContentFilter(display:excludingWindows: [])` with `capturesAudio = true` |
| **Exclude own app audio** | Pass own process `AudioObjectID` (translated via `kAudioHardwarePropertyTranslatePIDToProcessObject`) to `initStereoGlobalTapButExcludeProcesses:` | `SCStreamConfiguration.excludesCurrentProcessAudio = true` (default `false`) |
| **Per-app / per-process audio** | `initStereoMixdownOfProcesses:` / `initMonoMixdownOfProcesses:` targeting process `AudioObjectID`s; dynamically updatable via `kAudioTapPropertyDescription` | `SCContentFilter(display:including:exceptingWindows:)` with `[SCRunningApplication]`, or `initWithDesktopIndependentWindow:` |
| **Video stream overhead** | None (pure `coreaudiod` HAL audio path) | Required by API design (`SCContentFilter` always binds to a display or window; audio-only apps must configure a minimal video stream and discard frames) |
| **Required TCC permission** | **System Audio Recording Only** (`NSAudioCaptureUsageDescription`) | **Screen & System Audio Recording** (`kTCCServiceScreenCapture`) |

**Key Primary-Source Details & Gotchas:**

- **CoreAudio Process Tap pipeline:** `AudioHardwareCreateProcessTap(_:_:)` accepts a `CATapDescription` and returns an `AudioObjectID` for the tap (`AudioHardwareDestroyProcessTap(_:)` tears it down) ([Apple Docs: Capturing system audio with Core Audio taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps), [AudioHardwareCreateProcessTap](https://developer.apple.com/documentation/coreaudio/audiohardwarecreateprocesstap(_:_:)), [CATapDescription](https://developer.apple.com/documentation/coreaudio/catapdescription)). A process tap has no I/O path of its own (`CoreAudio/AudioHardware.h`); it must be attached via `kAudioAggregateDeviceTapListKey` (`kAudioSubTapUIDKey`) to a private HAL aggregate device (`kAudioAggregateDeviceIsPrivateKey = 1`, `AudioHardwareCreateAggregateDevice`), then read via `AudioDeviceCreateIOProcID` / `AudioDeviceStart` ([insidegui/AudioCap](https://github.com/insidegui/AudioCap), [Chromium `catap_audio_input_stream.mm`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_audio_input_stream.mm)).
- **Multi-process meeting apps on macOS 14.2–15.x:** In `CoreAudio/CATapDescription.h`, `bundleIDs` and `processRestoreEnabled` are `API_AVAILABLE(macos(26.0))`—on macOS 14.2–15.x, `CATapDescription.processes` only accepts `AudioObjectID`s of HAL `AudioProcess` objects. Because Chromium-based browsers (Google Meet, Teams web) and Electron apps emit audio from helper/utility child processes rather than the main UI PID, per-app tapping on macOS 14.2–15.x requires enumerating `kAudioHardwarePropertyProcessObjectList`, matching child PIDs / `kAudioProcessPropertyBundleID` and `kAudioProcessPropertyIsRunningOutput`, and updating `kAudioTapPropertyDescription` if audio helpers respawn. For ad-hoc or browser-based Meeting Windows, a global tap excluding the host Electron app (`initStereoGlobalTapButExcludeProcesses:`) is significantly more resilient to helper process churn.
- **Mute modes:** `CATapDescription.muteBehavior` supports `CATapUnmuted` (default—plays to speakers and tap), `CATapMuted`, and `CATapMutedWhenTapped` (`CoreAudio/CATapDescription.h`). For a passive meeting recorder, always use `CATapUnmuted`.
- **macOS 15 Sequoia `coreaudiod` publication race:** Immediately querying `kAudioTapPropertyFormat` after `AudioHardwareCreateProcessTap` can transiently return `kAudioHardwareBadObjectError` (`!obj`) on macOS 15 before `coreaudiod` finishes publishing the tap object; production implementations should retry `kAudioTapPropertyFormat` with short backoff (e.g., 10–50 ms) before failing tap initialization ([makeusabrew/audiotee](https://github.com/makeusabrew/audiotee)).
- **Electron built-in `getDisplayMedia` caveats:** Electron's `session.setDisplayMediaRequestHandler` with `{ audio: 'loopback' }` delegates to Chromium's macOS loopback backend (which itself migrated to `CatapAudioInputStream` under `#mac-catap-loopback-audio-for-screen-share` on macOS 14.2+), but still couples audio capture to a display/video capture request and system-picker constraints (`useSystemPicker`), making a dedicated Native Bridge strictly superior for audio-only Recording Sessions ([Electron `session.setDisplayMediaRequestHandler`](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts), [Chromium `catap_api.h`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_api.h)).

### 1.2 Microphone Audio Pairing

- **`SCStreamConfiguration.captureMicrophone` (macOS 15.0+):** Introduced at WWDC24 ([WWDC24 Session 10088](https://developer.apple.com/videos/play/wwdc2024/10088/), [SCStreamConfiguration.captureMicrophone](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/capturemicrophone)), setting `captureMicrophone = true` (with optional `microphoneCaptureDeviceID` matching `AVCaptureDevice.uniqueID`) emits microphone PCM buffers on `SCStreamOutputType.microphone` synchronized to `SCStream.synchronizationClock`. **Two disqualifiers for `meeting-capture-kit` v1:**
  1. It requires **macOS 15.0+** (`API_AVAILABLE(macos(15.0))` in `ScreenCaptureKit/SCStream.h`), excluding macOS 14.2–14.7.
  2. It requires an active `SCStream`, dragging in full Screen Recording TCC permissions.
- **Separate CoreAudio HAL (`AUHAL` / `AudioDeviceCreateIOProcID`) or `AVAudioEngine` input:** Works uniformly on **macOS 14.2+**, requires only `NSMicrophoneUsageDescription` (verified via `AVCaptureDevice.authorizationStatus(for: .audio)`), exposes device-change notifications (`kAudioHardwarePropertyDefaultInputDevice`), and pairs cleanly with CoreAudio Process Tap without invoking `ScreenCaptureKit` ([Apple Docs: Requesting Authorization for Media Capture on macOS](https://developer.apple.com/documentation/avfoundation/cameras-and-media-capture/requesting-authorization-for-media-capture-on-macos)).

---

## 2. macOS TCC Permissions, `Info.plist` Keys, and Privacy Indicators

### 2.1 `NSAudioCaptureUsageDescription` vs. Screen Recording

| Dimension | CoreAudio Process Tap (`NSAudioCaptureUsageDescription`) | Screen Recording (`ScreenCaptureKit` / `CGRequestScreenCaptureAccess`) |
|---|---|---|
| **`Info.plist` key** | `NSAudioCaptureUsageDescription` (required, macOS 14.2+) ([Apple Docs](https://developer.apple.com/documentation/bundleresources/information_property_list/nsaudiocaptureusagedescription)) | None strictly required by API (OS renders generic screen-recording dialog) |
| **System Settings location** | **Privacy & Security > Screen & System Audio Recording > System Audio Recording Only** ([Apple Support](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-on-mac-mchle7037f1b/mac)) | **Privacy & Security > Screen & System Audio Recording** (top list) |
| **Public preflight / request API** | **None.** `CGPreflightScreenCaptureAccess()` checks Screen Recording *only*, not System Audio Recording Only. Prompt fires on first aggregate-device I/O start. | `CGPreflightScreenCaptureAccess()` and `CGRequestScreenCaptureAccess()` (`CoreGraphics/CGWindow.h`, macOS 10.15+) ([CGPreflightScreenCaptureAccess](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess()), [CGRequestScreenCaptureAccess](https://developer.apple.com/documentation/coregraphics/cgrequestscreencaptureaccess())) |
| **Denial failure mode** | **Silent failure:** `AudioHardwareCreateProcessTap` and `AudioDeviceStart` return `noErr` and emit all-zero PCM buffers if permission is denied or `NSAudioCaptureUsageDescription` is missing ([insidegui/AudioCap](https://github.com/insidegui/AudioCap)) | `SCShareableContent.getShareableContent` / `SCStream.startCapture` fails with `SCStreamErrorUserDeclined` |
| **App restart required on grant?** | **No**—takes effect immediately after user clicks Allow | **Yes**—toggling in System Settings prompts **Quit & Reopen** for the running process to receive screen frames |
| **Microphone permission** | Independent; requires `NSMicrophoneUsageDescription` ([Apple Docs](https://developer.apple.com/documentation/bundleresources/information_property_list/nsmicrophoneusagedescription)) | Independent; requires `NSMicrophoneUsageDescription` when `captureMicrophone = true` |

> **Preflight implementation note for `meeting-capture-kit`:** Because macOS provides no public TCC preflight function for System Audio Recording Only (`kTCCServiceAudioCapture`), the Native Bridge must avoid relying on `CGPreflightScreenCaptureAccess()` for audio-only status. For non-App-Store Electron apps, `insidegui/AudioCap` demonstrates checking private `TCC.framework` SPI behind an optional compile flag, while App-Store-safe builds rely on triggering a short probe tap / detecting sustained all-zero buffers coupled with UI guidance to **System Settings > Privacy & Security > Screen & System Audio Recording > System Audio Recording Only** ([insidegui/AudioCap](https://github.com/insidegui/AudioCap)).

### 2.2 macOS 15 Sequoia Recurring Re-Authorization Prompts

- **Screen Recording (`ScreenCaptureKit` / `CGDisplayStream`):** macOS 15 Sequoia introduced mandatory periodic re-authorization for apps that capture screen and audio programmatically without going through `SCContentSharingPicker` (*"[App] is requesting to bypass the system private window picker and directly access your screen and audio"*). Early developer betas prompted weekly; Apple adjusted the release cadence to **monthly** (and on first capture after system restarts), tracked in `replayd`'s `ScreenCaptureApprovals.plist` with no supported API or MDM toggle to permanently suppress it ([Apple Support: Control access to screen and system audio recording](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-on-mac-mchle7037f1b/mac), [WWDC23 Session 10136: `SCContentSharingPicker`](https://developer.apple.com/videos/play/wwdc2023/10136/)).
- **CoreAudio Process Tap:** Using `AudioHardwareCreateProcessTap` avoids requesting visual Screen Recording access entirely (never triggering the alarming *"directly access your screen"* bypass dialog or forcing a Quit & Reopen). Because System Audio Recording Only still lives under Apple's Screen & System Audio Recording privacy umbrella in Sequoia, the Native Bridge should still treat authorization as revocable/re-confirmable at any session start and surface clear recovery events to the Electron host if the tap emits silence or OS re-consent is required.

### 2.3 Menu Bar & Control Center Privacy Indicators

Per Apple's official Control Center guide ([Apple Support: Use Control Center on Mac](https://support.apple.com/guide/mac-help/use-control-center-on-mac-mchle555546c/mac)):

- **Purple dot (next to Control Center):** Indicates **system audio is being recorded**—triggered by **both** CoreAudio Process Tap and `ScreenCaptureKit` audio capture.
- **Orange dot:** Indicates the **microphone** is active (triggered whenever the Local Participant mic stream is open).
- **Green dot:** Indicates the **camera** is active.
- Only one dot appears at a time next to Control Center; clicking Control Center lists every app currently accessing microphone, camera, location, or system audio.
- **Screen-capture menu bar item difference:** Starting an `SCStream` video capture additionally displays macOS's persistent **purple screen-sharing status item** (pill/icon with stream management and Stop Sharing controls in the menu bar), whereas an audio-only CoreAudio Process Tap only activates the Control Center privacy dot—less intrusive UX for an audio-only meeting recorder.

---

## 3. Acoustic Echo Cancellation (AEC)

When the Local Participant joins a meeting on MacBook speakers without headphones, Remote Participant audio bleeds into the microphone track, causing duplicate transcription and misattribution unless AEC removes the far-end reference from the microphone signal.

### 3.1 Why `AVAudioEngine` Voice Processing / `kAudioUnitSubType_VoiceProcessingIO` Is Unsuitable

Inspecting `AVFAudio/AVAudioIONode.h` and `AudioToolbox/AudioUnitProperties.h` reveals four architectural deal-breakers for a passive meeting recorder:

1. **Wrong reference-signal model & forced duplex I/O:** Enabling `inputNode.setVoiceProcessingEnabled(true)` automatically enables voice processing on **both** `inputNode` and `outputNode`, instantiating `kAudioUnitSubType_VoiceProcessingIO` (`AUVoiceIO`) and creating an internal CoreAudio aggregate device (`AVFAudio/AVAudioIONode.h`; [AVAudioIONode.setVoiceProcessingEnabled(_:)](https://developer.apple.com/documentation/avfaudio/avaudioionode/setvoiceprocessingenabled(_:))). `AUVoiceIO` is built for VoIP apps that play far-end audio through *their own* output bus; in `meeting-capture-kit`, the remote audio is played by Zoom/Chrome/Teams, not by the Electron app, leading to route contention and unreliable cancellation of third-party app playback.
2. **Unavoidable system-audio ducking:** `AUVoiceIO` automatically ducks non-voice/other system audio to prioritize its own VoIP stream. In macOS 14+ ([WWDC23 Session 10235: What's new in voice processing](https://developer.apple.com/videos/play/wwdc2023/10235/), [voiceProcessingOtherAudioDuckingConfiguration](https://developer.apple.com/documentation/avfaudio/avaudioinputnode/voiceprocessingotheraudioduckingconfiguration)), `AVAudioVoiceProcessingOtherAudioDuckingLevel` only offers `.default` (0), `.min` (10), `.mid` (20), and `.max` (30)—**there is no `.off` / disable level** (`kAUVoiceIOProperty_DuckNonVoiceAudio` is iOS-only and deprecated in `AudioToolbox/AudioUnitProperties.h`). Turning on `VoiceProcessingIO` in a passive recorder actively ducks the user's live Zoom/Meet/Teams audio.
3. **Bluetooth HFP profile switching:** Because `VoiceProcessingIO` binds both input and output through an internal aggregate device, using AirPods or a Bluetooth headset triggers macOS to switch from high-fidelity stereo A2DP to bidirectional mono **HFP/SCO (8 kHz or 16 kHz)**, degrading call playback quality and causing race-condition startup errors during profile transitions.
4. **Format rigidity & Spatial Audio failures:** `AVAudioIONode.h` requires identical formats on `inputNode` output and `outputNode` input (with no hardware format conversion on `AVAudioInputNode`), and multi-channel/Spatial Audio speaker profiles can cause `VoiceProcessingIO` initialization failures (e.g., error `-10875`) when `AUVoiceIO` expects a standard 2-channel layout.

### 3.2 Recommended Approach: Software AEC via WebRTC APM (AEC3)

Use **WebRTC's Audio Processing Module (APM / AEC3)** (`webrtc::AudioProcessing`, [`api/audio/audio_processing.h`](https://webrtc.googlesource.com/src/+/refs/heads/main/api/audio/audio_processing.h)) in software on a dedicated DSP thread:

- **Signal flow:** Feed the captured CoreAudio Process Tap audio (`system` track, downmixed to mono or stereo) as the far-end render reference (`ProcessReverseStream` / `AnalyzeRender`), and feed the raw CoreAudio HAL microphone stream (`microphone` track) as the near-end capture input (`ProcessStream`).
- **Why AEC3 fits `meeting-capture-kit`:**
  - Zero modification to macOS output routing—never ducks Zoom/Meet/Teams audio and never triggers Bluetooth HFP switching when output is A2DP headphones and input is a built-in/USB mic.
  - Operates on 10 ms frames natively at 16 kHz, 32 kHz, or 48 kHz, directly providing AEC3, optional noise suppression (NS), and high-pass filtering.
  - Completely agnostic to which external application produces the remote audio.
  - **Operational requirement:** Provide an accurate stream delay (`set_stream_delay_ms`) derived from CoreAudio host timestamps (`AudioTimeStamp.mHostTime`) plus reported device latencies (`kAudioDevicePropertyLatency` + `kAudioDevicePropertySafetyOffset`), and compensate for clock drift between mic and output devices so AEC3's adaptive filter remains locked.

---

## 4. Audio Format, Sample Rate, Clock Sync & Latency Guarantees

### 4.1 Native Formats & Recommended Canonical Pipeline

- **CoreAudio Process Tap (`kAudioTapPropertyFormat`):** Delivers CoreAudio HAL linear PCM, typically **32-bit `Float32`** at the tapped output device's nominal sample rate (commonly **48 kHz** on Apple Silicon Macs, though 44.1 kHz, 96 kHz, or 16/8 kHz on Bluetooth HFP can occur). Channel layout follows the `CATapDescription` (`isMono` -> 1 ch, stereo mixdown -> 2 ch).
- **Microphone HAL input:** Native hardware **32-bit `Float32`** PCM at the selected input device's sample rate (typically 48 kHz built-in/USB, or 16/8 kHz on Bluetooth HFP).
- **`ScreenCaptureKit` (for comparison):** `SCStreamOutputType.audio` defaults to **48 kHz, 2 channels, Float32 non-interleaved PCM** (configurable via `SCStreamConfiguration.sampleRate` and `channelCount`), whereas `SCStreamOutputType.microphone` (macOS 15+) emits the microphone's **native hardware format** (`ScreenCaptureKit/SCStream.h`).
- **Recommended `meeting-capture-kit` format policy:**
  - Capture both tracks in native `Float32` inside CoreAudio `IOProc` callbacks.
  - Resample off the real-time thread (via `AudioConverterRef` / `AVAudioConverter`) into a common DSP rate (**48 kHz Float32** for archival/AEC3 or **16 kHz Float32** for low-CPU AEC3) and emit **16 kHz mono Int16 PCM** (standard for Whisper, Deepgram, AssemblyAI) to Transcription Providers while optionally exposing 48 kHz Float32/Int16 raw tracks for local recording.

### 4.2 Clock Drift Between Microphone and System Tap

Because the microphone (e.g., USB/Bluetooth mic) and the system output device (e.g., speakers, external DAC, AirPods) are driven by independent hardware oscillators, their clocks typically drift by **10–100 ppm** (~36–360 ms per hour). Uncompensated drift breaks WebRTC AEC3 filter convergence within minutes and causes dual-track transcript/recording skew over long meetings.

CoreAudio offers two clock-synchronization architectures (`CoreAudio/AudioHardware.h`):

1. **Unified Private Aggregate Device (Mic Sub-Device + Process Tap Sub-Tap):**
   - Combine the mic (`kAudioAggregateDeviceSubDeviceListKey`) and process tap (`kAudioAggregateDeviceTapListKey`) in a single private `AudioAggregateDevice` (`kAudioAggregateDeviceIsPrivateKey = 1`), designate the clock master (`kAudioAggregateDeviceMainSubDeviceKey` or `kAudioAggregateDeviceClockDeviceKey`), and enable HAL drift compensation (`kAudioSubTapDriftCompensationKey = 1`, `kAudioSubTapDriftCompensationQualityKey = kAudioAggregateDriftCompensationHighQuality`).
   - *Pros:* Single synchronized `IOProc` callback, OS-managed SRC drift compensation, deterministic relative latency ideal for AEC3.
   - *Tradeoffs:* Requires tearing down and rebuilding the aggregate device whenever either default input or default output changes mid-meeting; pairing a Bluetooth headset's mic and output in one aggregate triggers HFP mode.
2. **Decoupled Tap Aggregate + Separate Mic HAL Device with Host-Time Alignment (Recommended for resilience):**
   - Run the Process Tap in its own private aggregate device (with `kAudioSubTapDriftCompensationKey = 1` and `kAudioAggregateDeviceTapAutoStartKey`) and open the microphone on a separate HAL input `AudioDeviceIOProcID` (the pattern used by Chromium's [`CatapAudioInputStream`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_audio_input_stream.mm)).
   - Timestamp every buffer using `AudioTimeStamp.mHostTime` (converted via `AudioConvertHostTimeToNanos` / `mach_timebase_info`), and perform lightweight software drift compensation / dynamic resampling on the DSP thread before feeding WebRTC AEC3.
   - *Pros:* Switching a mic or output device mid-call only reinitializes the affected stream without interrupting the other track, and avoids cross-device Bluetooth HFP side effects.

### 4.3 Latency & Real-Time Thread Guarantees

- CoreAudio HAL `IOProc` callbacks execute on a real-time priority thread (`CA_REALTIME_API` in `CoreAudio/AudioHardware.h`) with configurable buffer sizes (`kAudioDevicePropertyBufferFrameSize`, commonly 128–512 frames = **2.7–10.7 ms** at 48 kHz).
- **Real-time safety invariant:** Never allocate memory, acquire blocking mutexes, invoke Node-API/Electron IPC, or perform disk I/O inside `AudioDeviceIOProc`. Missing HAL deadlines causes `coreaudiod` to drop frames or silently output zeros without throwing an error. Copy samples into lock-free single-producer/single-consumer (SPSC) ring buffers and run resampling, WebRTC AEC3, and IPC chunking on a dedicated worker thread.
- **Latency accounting:** Compute end-to-end relative delay from `inInputTime->mHostTime`, `kAudioDevicePropertyLatency`, `kAudioDevicePropertySafetyOffset`, and `kAudioStreamPropertyLatency` (noting that aggregate + tap latency reporting can under-report by a buffer cycle, which WebRTC AEC3's delay estimator tolerates when seeded within ~10–20 ms).

---

## 5. Forward-Compatible Screenshare Capture Seam (Post-v1)

### 5.1 Coexistence of CoreAudio Process Tap and `ScreenCaptureKit` Video

CoreAudio Process Tap and `ScreenCaptureKit` video **coexist cleanly with zero architectural conflict**:

- **Production precedent in Chromium:** Chromium's macOS 14.2+ screen-sharing pipeline pairs `ScreenCaptureKit` for video frames with [`CatapAudioInputStream`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_audio_input_stream.mm) (CoreAudio Process Tap) for system audio loopback ([`media/audio/mac/catap_api.h`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_api.h)).
- **Independent OS subsystems:** CoreAudio Process Tap runs in `coreaudiod` HAL; `ScreenCaptureKit` runs in `replayd` / WindowServer. An `SCStream` configured with `capturesAudio = false` and `captureMicrophone = false` captures video frames (`SCStreamOutputType.screen`) without touching any audio device or interfering with the active Process Tap or HAL mic stream.
- **Shared monotonic clock domain:** Both CoreAudio (`AudioTimeStamp.mHostTime`) and `ScreenCaptureKit` (`CMSampleBufferGetPresentationTimeStamp` / `SCStreamFrameInfoDisplayTime`, backed by `CMClockGetHostTimeClock()`) use `mach_absolute_time` ([WWDC22 Session 10156](https://developer.apple.com/videos/play/wwdc2022/10156/)). Audio PCM chunks from CoreAudio and video frames from `SCStream` can therefore be muxed or aligned to a single timeline with sub-millisecond accuracy.

### 5.2 Recommended Native Bridge Architecture Seam

To ensure audio-only v1 users **never** see a Screen Recording prompt while keeping post-v1 screenshare/video capture drop-in clean, `meeting-capture-kit`'s Native Bridge should separate capture backends and permission scopes cleanly:

```text
NativeBridge
├── PermissionManager
│   ├── 'microphone'     -> AVCaptureDevice (NSMicrophoneUsageDescription)
│   ├── 'system-audio'   -> CoreAudio Process Tap (NSAudioCaptureUsageDescription)  [v1]
│   ├── 'accessibility'  -> AXIsProcessTrustedWithOptions                           [v1]
│   └── 'screen-capture' -> CGPreflightScreenCaptureAccess / SCContentSharingPicker [post-v1 opt-in]
└── RecordingSession (shared mach_absolute_time clock epoch)
    ├── AudioCaptureEngine [v1, always active]
    │   ├── SystemAudioTap   (AudioHardwareCreateProcessTap + private AggregateDevice)
    │   ├── MicInputHAL      (CoreAudio HAL IOProc, no VoiceProcessingIO)
    │   └── DspPipeline      (Lock-free ring buffers -> Host-time align + SRC -> WebRTC AEC3)
    └── VideoCaptureEngine [post-v1 seam, lazy-loaded only when video/screenshare requested]
        └── SCStream         (capturesAudio = false, captureMicrophone = false, optional SCContentSharingPicker)
```

**Design implications for `meeting-capture-kit` v1:**
1. **Split permission types in the public SDK:** Separate `'system-audio'` from `'screen-capture'` (updating the planned API preview in `README.md` so v1 audio-only apps request `'microphone'`, `'system-audio'`, and `'accessibility'`, reserving `'screen-capture'` strictly for post-v1 video capture).
2. **Use `SCContentSharingPicker` when adding post-v1 video:** When post-v1 screenshare is added, supporting [`SCContentSharingPicker`](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker) (macOS 14.0+) allows users to grant per-session window/display video capture without triggering macOS 15 Sequoia's recurring monthly "bypass the system private window picker" prompt ([WWDC23 Session 10136](https://developer.apple.com/videos/play/wwdc2023/10136/)).
3. **Include monotonic `hostTimeNs` on every emitted PCM chunk from day one:** Carrying `mach_absolute_time`-derived timestamps on every v1 `microphone` and `system` audio chunk guarantees that post-v1 `SCStream` video frames slot directly into the same Recording Session timeline without breaking the Native Bridge protocol.

---

## Primary Sources

- **Apple Developer Documentation & SDK Headers:**
  - [Capturing system audio with Core Audio taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps)
  - [`AudioHardwareCreateProcessTap(_:_:)`](https://developer.apple.com/documentation/coreaudio/audiohardwarecreateprocesstap(_:_:)) (`CoreAudio/AudioHardwareTapping.h`)
  - [`CATapDescription`](https://developer.apple.com/documentation/coreaudio/catapdescription) (`CoreAudio/CATapDescription.h`)
  - [`NSAudioCaptureUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsaudiocaptureusagedescription)
  - [`NSMicrophoneUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsmicrophoneusagedescription)
  - [Requesting Authorization for Media Capture on macOS](https://developer.apple.com/documentation/avfoundation/cameras-and-media-capture/requesting-authorization-for-media-capture-on-macos)
  - [`SCStreamConfiguration`](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration), [`captureMicrophone`](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/capturemicrophone), [`excludesCurrentProcessAudio`](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/excludescurrentprocessaudio) (`ScreenCaptureKit/SCStream.h`)
  - [`SCContentFilter`](https://developer.apple.com/documentation/screencapturekit/sccontentfilter) & [`SCContentSharingPicker`](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker) (`ScreenCaptureKit/SCContentSharingPicker.h`)
  - [`CGPreflightScreenCaptureAccess()`](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess()) & [`CGRequestScreenCaptureAccess()`](https://developer.apple.com/documentation/coregraphics/cgrequestscreencaptureaccess()) (`CoreGraphics/CGWindow.h`)
  - [`AVAudioIONode.setVoiceProcessingEnabled(_:)`](https://developer.apple.com/documentation/avfaudio/avaudioionode/setvoiceprocessingenabled(_:)) & [`voiceProcessingOtherAudioDuckingConfiguration`](https://developer.apple.com/documentation/avfaudio/avaudioinputnode/voiceprocessingotheraudioduckingconfiguration) (`AVFAudio/AVAudioIONode.h`, `AudioToolbox/AudioUnitProperties.h`)
- **Apple WWDC Sessions & Support Guides:**
  - [WWDC22 Session 10156: Meet ScreenCaptureKit](https://developer.apple.com/videos/play/wwdc2022/10156/)
  - [WWDC23 Session 10136: What's new in ScreenCaptureKit](https://developer.apple.com/videos/play/wwdc2023/10136/)
  - [WWDC23 Session 10235: What's new in voice processing](https://developer.apple.com/videos/play/wwdc2023/10235/)
  - [WWDC24 Session 10088: Capture HDR content with ScreenCaptureKit](https://developer.apple.com/videos/play/wwdc2024/10088/)
  - [Apple Support: Use Control Center on Mac](https://support.apple.com/guide/mac-help/use-control-center-on-mac-mchle555546c/mac)
  - [Apple Support: Control access to screen and system audio recording on Mac](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-on-mac-mchle7037f1b/mac)
- **Open-Source Primary Implementations:**
  - [Chromium `media/audio/mac/catap_audio_input_stream.mm`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_audio_input_stream.mm) & [`media/audio/mac/catap_api.h`](https://chromium.googlesource.com/chromium/src/+/main/media/audio/mac/catap_api.h)
  - [WebRTC `api/audio/audio_processing.h`](https://webrtc.googlesource.com/src/+/refs/heads/main/api/audio/audio_processing.h)
  - [Electron `session.setDisplayMediaRequestHandler`](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts)
  - [`insidegui/AudioCap`](https://github.com/insidegui/AudioCap)
  - [`makeusabrew/audiotee`](https://github.com/makeusabrew/audiotee)

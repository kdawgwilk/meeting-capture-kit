# Electron-to-Native Bridge Architectures on macOS

**Scope:** Open-source Electron SDK (`meeting-capture-kit`) targeting **macOS 14.2+ on Apple Silicon (`arm64`)**, distributed outside the Mac App Store as **Developer ID–signed, Hardened Runtime–enabled, and notarized** Electron apps (packaged via Electron Forge or `electron-builder`).

---

## Executive Summary & Architecture Comparison

Three viable native bridge architectures exist for calling Apple's Core Audio Process Taps (`AudioHardwareCreateProcessTap`), ScreenCaptureKit (`SCStream`), AVFoundation microphone capture, and Accessibility (`AXUIElement`) APIs from Electron:

1. **Standalone Swift CLI / Helper Sidecar** — A Swift Mach-O executable spawned by Electron's main process (`child_process.spawn`), communicating over stdio pipes, Unix domain sockets (`AF_UNIX`), and optionally POSIX shared memory / `IOSurface` handles.
2. **Rust N-API (`napi-rs`) Native Addon (`.node`)** — A prebuilt Node-API dynamic library compiled in Rust using `objc2` / `cidre` (or a C/Swift FFI bridge like `swift-bridge`) and loaded into Electron's main process (or a `utilityProcess`).
3. **Direct Swift / Objective-C++ Node-API (`.node`) Addon** — A Node-API `.node` binary built either with `node-addon-api` + Objective-C++ (`.mm`) via `node-gyp`/`cmake-js` (optionally linking a Swift static library) or directly in Swift via `node-swift`.

| Dimension | 1. Standalone Swift Helper Sidecar | 2. Rust `napi-rs` `.node` Addon | 3. Swift / Obj-C++ Node-API `.node` Addon |
| :--- | :--- | :--- | :--- |
| **TCC Attribution** | Inherits parent `.app` via macOS Responsible Process chain *if* spawned normally (no disclaim) and signed with required Hardened Runtime entitlements on the helper binary itself. | Single PID & audit token inside Electron main process (`YourApp.app`); simplest TCC attribution. | Single PID & audit token inside Electron main process (`YourApp.app`); simplest TCC attribution. |
| **Audio Throughput & Latency** | Easily handles dual 48 kHz Float32 PCM (< 0.8 MB/s) over UDS/pipe (~5–15 µs kernel latency, 64 KiB pipe buffer). | Easily handles audio via bounded `ThreadsafeFunction` (`max_queue_size`), with mandatory copy into V8 Memory Cage. | Easily handles audio via `Napi::ThreadSafeFunction`, with mandatory copy into V8 Memory Cage. |
| **Future Video (Screenshare)** | Needs VideoToolbox H.264/HEVC encoding in helper or cross-process `IOSurfaceID` / POSIX `shm_open` ring buffer. | Still cannot zero-copy raw frames into V8 (V8 Memory Cage); needs native VideoToolbox encode or `IOSurface`. | Same V8 Memory Cage constraint; native VideoToolbox encode or `IOSurface` directly in Obj-C++/Swift. |
| **Electron / Node ABI Stability** | **Zero ABI coupling** across all Electron, Node, and V8 major upgrades. | **High** (pure Node-API ABI stability; prebuilt per-arch `.node` via npm `optionalDependencies`). | **High** if strictly pure Node-API (`#include <node_api.h>` + `NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED`); `node-swift` toolchain is younger. |
| **Apple 14.2+ API Ergonomics** | **Best** — First-class Swift SDKs (`CoreAudio`, `ScreenCaptureKit`, `AVFoundation`, `AX`, `VideoToolbox`). | **Hardest** — Relies on `objc2` / `cidre` / `screencapturekit-rs` or Swift FFI glue for rapidly evolving macOS 14.2+/15 APIs. | **Good** — Direct Obj-C/Swift access, though `.mm` + Node-API lifecycle + ARC bridging adds boilerplate; `node-swift` reduces glue. |
| **Packaging & Signing Friction** | Must live outside ASAR (`extraFiles` to `Contents/MacOS` or `Contents/Helpers` per Apple bundle rules) and receive per-binary Hardened Runtime + `audio-input` entitlement. | Standard `asarUnpack` / `@electron-forge/plugin-auto-unpack-natives`; signed automatically by `@electron/osx-sign` inside `app.asar.unpacked`. | Same `.node` unpacking & signing flow as `napi-rs`; requires CI prebuilds so consumers don't need Xcode at `npm install`. |
| **Crash & Hang Isolation** | **Complete** — CoreAudio HAL deadlock or AX segfault kills only the helper; Electron respawns it cleanly. | **None in main process** (kills entire Electron app); recoverable if isolated inside Electron `utilityProcess.fork()`. | **None in main process** (kills entire Electron app, and main-thread stalls freeze AppKit/IPC); recoverable inside `utilityProcess.fork()`. |

---

## 1. macOS TCC Permission Attribution (Critical Analysis)

### How macOS TCC Resolves Child Processes: The Responsible Process Chain

On macOS, Transparency, Consent, and Control (`tccd`) does not blindly attribute privacy prompts to the leaf executable making a system call. Instead, XNU tracks a **Responsible Process** chain across process spawns:

- When Electron's main process (`YourApp.app/Contents/MacOS/YourApp`) spawns a helper binary via Node's `child_process.spawn` (which calls `posix_spawn` through `libuv` without disclaiming responsibility), macOS assigns `YourApp.app` as the child's **responsible process** (inspectable at runtime via `sudo launchctl procinfo <pid> | grep responsible`).
- When that helper requests TCC-protected services, `tccd` walks the responsibility chain up to `YourApp.app`, displays `YourApp`'s name/icon and `Info.plist` usage descriptions in the user prompt, and records the grant against `YourApp.app`'s bundle identifier and designated code requirement ([TN3127: Inside Code Signing: Requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)).
- Responsibility is severed only if the parent explicitly disclaims it (using Apple's private `responsibility_spawnattrs_setdisclaim`—exposed in Electron's [`utilityProcess.fork()`](https://www.electronjs.org/docs/latest/api/utility-process) as `disclaim: true`) or if the helper is launched independently (e.g., via `launchd` or a detached launcher without a GUI `.app` ancestor).

### Per-Permission Breakdown: Sidecar vs. In-Process `.node` Addon

#### A. Microphone (`kTCCServiceMicrophone`)
- **In-process `.node` addon:** Runs in `YourApp.app`'s main PID. Requires `NSMicrophoneUsageDescription` in `YourApp.app/Contents/Info.plist` ([`NSMicrophoneUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsmicrophoneusagedescription)) and `com.apple.security.device.audio-input = true` in the main app's Hardened Runtime entitlements ([`com.apple.security.device.audio-input`](https://developer.apple.com/documentation/bundleresources/entitlements/com_apple_security_device_audio-input)).
- **Spawned Swift sidecar:** Attribution maps to `YourApp.app` (no duplicate System Settings entry), **but Hardened Runtime entitlements are enforced per Mach-O executable**. If the sidecar binary opens the microphone (via `AVCaptureDevice` / `AVAudioEngine` / CoreAudio input) under Hardened Runtime *without* `com.apple.security.device.audio-input` signed directly onto the sidecar binary itself, `tccd` silently denies the request with no prompt (`service: kTCCServiceMicrophone requires entitlement com.apple.security.device.audio-input but it is missing`). **Both** the parent `.app` and the helper executable must carry `com.apple.security.device.audio-input`.

#### B. System Audio Recording Only (`kTCCServiceAudioCapture` — macOS 14.2+ Core Audio Process Taps)
- **API & Usage Description:** Using `AudioHardwareCreateProcessTap` with a `CATapDescription` requires `NSAudioCaptureUsageDescription` in `Info.plist` ([Capturing system audio with Core Audio taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps), [`NSAudioCaptureUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsaudiocaptureusagedescription)). This triggers macOS's lighter-weight **System Audio Recording Only** permission (under *System Settings > Privacy & Security > Screen & System Audio Recording*) rather than full Screen Recording.
- **The Silent Zero-Fill Trap:** Regardless of architecture, if `NSAudioCaptureUsageDescription` is missing from the responsible `.app`'s `Info.plist` or if the user denies/revokes permission (or a rebuild invalidates the designated requirement), `AudioHardwareCreateProcessTap` still returns `noErr` and delivers **pure zero-filled (silent) PCM buffers** instead of an error.
- **Sidecar vs. In-Process:** Production Swift sidecars like [`makeusabrew/audiotee`](https://github.com/makeusabrew/audiotee) + [`makeusabrew/audioteejs`](https://github.com/makeusabrew/audioteejs) demonstrate that when a Developer ID–signed Electron `.app` includes `NSAudioCaptureUsageDescription` in its `Info.plist` and spawns the signed Swift helper as a child process, macOS attributes the prompt and System Settings toggle cleanly to the parent `.app` bundle. However, during local `electron .` development (launched from Terminal or VS Code), macOS attributes responsibility to the parent Terminal/IDE rather than Electron, which can mask missing `Info.plist` keys until tested in a packaged `.app`.

#### C. Screen Recording (`kTCCServiceScreenCapture` — ScreenCaptureKit)
- **Sidecar vs. In-Process:** Like audio capture, `SCStream` / `SCShareableContent` calls from a non-disclaimed child helper attribute to the responsible parent `.app` bundle in System Settings.
- **Gotcha with Standalone Binaries:** If a helper is ever launched outside the `.app`'s spawn tree (e.g., via `launchd` or with `disclaim: true`) or lacks a valid code signature, `tccd` attributes the prompt to the raw Unix executable, creating a confusing bare terminal-icon entry in System Settings alongside the `.app` (duplicate entry).

#### D. Accessibility (`kTCCServiceAccessibility` — `AXIsProcessTrusted`)
- **Mechanics:** `AXIsProcessTrusted()` and `AXIsProcessTrustedWithOptions(_:)` query `tccd` using the calling process's audit token and its responsible process lineage ([`AXIsProcessTrusted`](https://developer.apple.com/documentation/applicationservices/1460720-axisprocesstrusted)).
- **Sidecar Pitfall & Best Practice:** While a cleanly spawned child helper inherits trust from a consistently signed parent `.app`, triggering the interactive Accessibility prompt (`kAXTrustedCheckOptionPrompt`) from an unbundled CLI binary or a misaligned helper can fail to register cleanly or attribute to the wrong binary if bundle context is missing. In Electron, the canonical pattern is to **check and prompt from Electron's main process** using [`systemPreferences.isTrustedAccessibilityClient(prompt)`](https://www.electronjs.org/docs/latest/api/system-preferences), while ensuring both the main `.app` and any helper binary share the exact same Developer ID Team ID and consistent designated requirements ([TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)).
- **Stale TCC Cache Hazard (All Architectures):** On macOS, re-signing or modifying a binary with ad-hoc signing (`identity: "-"`) changes its CDHash on every build, causing `AXIsProcessTrusted()` to return `false` even while System Settings still displays the toggle as enabled. Stable Developer ID signing (designated requirement anchored to Team ID + bundle identifier, not CDHash) eliminates this in production.

### Verdict on TCC
- **In-process `.node` addons** have the lowest TCC surface area: one PID, one audit token, one `Info.plist`, one set of Hardened Runtime entitlements, and zero possibility of duplicate System Settings entries or helper-entitlement drift.
- **A Swift helper sidecar** achieves equivalent single-app UX in System Settings **provided** three invariants are strictly enforced: (1) always spawned as a direct child of the Electron `.app` without disclaiming responsibility, (2) signed with the same Developer ID certificate, Hardened Runtime, and `com.apple.security.device.audio-input` entitlement, and (3) Accessibility prompting is initiated from Electron's main process (`systemPreferences.isTrustedAccessibilityClient`).

---

## 2. Binary PCM Audio Streaming: Throughput, Latency, Backpressure & Future Video

### Bandwidth Math: Audio vs. Video

| Workload | Raw Data Rate | Typical Chunk / Frame Size |
| :--- | :--- | :--- |
| Stereo 16 kHz, 16-bit PCM (`Int16`) | **64 KB/s** (62.5 KiB/s) | 1,280 B per 20 ms |
| Stereo 48 kHz, 16-bit PCM (`Int16`) | **192 KB/s** (187.5 KiB/s) | 3,840 B per 20 ms |
| Stereo 48 kHz, 32-bit Float PCM (`Float32`, CoreAudio native) | **384 KB/s** (375 KiB/s) | 7,680 B per 20 ms |
| Dual streams (Mic + System Audio) at 48 kHz `Float32` | **768 KB/s** (750 KiB/s) | 15,360 B per 20 ms |
| Future 1080p BGRA screenshare @ 30 fps (`1920×1080×4 B`) | **248.8 MB/s** | 8.29 MB/frame |
| Future 4K BGRA screenshare @ 30 fps (`3840×2160×4 B`) | **995.3 MB/s** | 33.18 MB/frame |
| Future 1080p VideoToolbox H.264/HEVC @ 30 fps (4–8 Mbps) | **0.5–1.0 MB/s** | ~17–33 KB/frame avg |

**Key takeaway:** Uncompressed dual-stream 48 kHz Float32 PCM (< 0.8 MB/s) is **3 to 4 orders of magnitude below** the bandwidth ceiling of every IPC and FFI mechanism on Apple Silicon. Raw uncompressed video frames (~250–1,000 MB/s), however, break naïve copying in *all three* architectures.

### Mandatory CoreAudio Real-Time Thread Rule (All Three Architectures)

CoreAudio's `AudioDeviceIOProc` executes on a high-priority real-time audio thread. Apple's Core Audio engineering guidelines prohibit **any** potentially blocking operation inside `AudioDeviceIOProc`: no `malloc`/`free`, no Objective-C/Swift allocations or ARC traffic, no mutexes/semaphores, no `write()` syscalls, and no `ThreadsafeFunction` calls.

Every architecture—whether sidecar, `napi-rs`, or Obj-C++/Swift `.node`—must follow a two-stage pipeline:
1. **Real-Time Stage (`AudioDeviceIOProc`):** Copy PCM samples into a pre-allocated, **lock-free SPSC ring buffer** (atomic read/write indices with acquire/release ordering). On ring overflow (consumer stalled), drop/overwrite cleanly and increment a dropped-frame counter—never block the audio thread.
2. **Non-Real-Time Stage (Dedicated Drain Thread):** Wake on chunk readiness (e.g., every 10–20 ms) and push frames across the bridge (UDS/pipe, POSIX shared memory, or Node-API `ThreadsafeFunction`).

### Transport Comparison

#### A. Stdio Pipe & Unix Domain Socket (`AF_UNIX`) — Sidecar
- **Kernel Buffering:** On macOS XNU (`bsd/sys/pipe.h`), anonymous pipes default to `PIPE_SIZE` (16 KiB) and dynamically scale up to `BIG_PIPE_SIZE` (64 KiB); unlike Linux (`F_SETPIPE_SZ`), macOS provides no public API to resize pipe buffers. At 768 KB/s, a 64 KiB pipe holds ~85 ms of audio before `write()` blocks (applying natural kernel backpressure to the non-RT drain thread).
- **Unix Domain Sockets (`AF_UNIX`) vs. Stdio:** Prefer **`AF_UNIX` sockets** (or a dedicated file descriptor via `stdio: ['pipe', 'pipe', 'pipe', 'pipe']`) over raw `stdout` when streaming multiple channels (mic + system audio + control/metadata JSON). `AF_UNIX` provides bidirectional framing, tunable socket buffers (`SO_SNDBUF`/`SO_RCVBUF`), multi-GB/s peak local throughput, and ~5–15 µs round-trip latency—avoiding accidental corruption of binary PCM by stray `print()`/`NSLog` output on `stdout`.
- **Backpressure:** If the Electron main process event loop stalls (e.g., GC pause or heavy JS work), the socket buffer absorbs jitter, and once full, non-blocking writes (`EAGAIN`/`EWOULDBLOCK`) let the sidecar's non-RT drain thread apply an explicit drop/ring-buffer policy with telemetry rather than growing memory unboundedly.

#### B. Node-API `ThreadsafeFunction` + `Buffer` — `napi-rs` & Obj-C++/Swift `.node`
- **Electron 21+ V8 Memory Cage Eliminates Zero-Copy External Buffers:** Starting in Electron 21, Electron enabled Chromium's **V8 Memory Cage (V8 Sandboxed Pointers)**, which mandates that every `ArrayBuffer` backing store live inside V8's reserved 4 GiB virtual address space ([Electron and the V8 Memory Cage](https://www.electronjs.org/blog/v8-memory-cage)). Calling `napi_create_external_buffer` or `napi_create_external_arraybuffer` fails with `napi_no_external_buffers_allowed` (or triggers a fatal V8 crash if unhandled) ([Node-API documentation](https://nodejs.org/api/n-api.html)).
  - **`napi-rs`** handles this automatically by detecting `napi_no_external_buffers_allowed` and falling back to `napi_create_buffer_copy` (`memcpy` from Rust `Vec<u8>` into a V8-owned buffer) ([NAPI-RS Buffer docs](https://napi.rs/docs/concepts/buffer)).
  - **C++/Obj-C++ `node-addon-api`** addons should compile with `#define NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED` before `<node_api.h>` so external-buffer calls fail at compile time rather than crashing inside Electron ([Node-API docs](https://nodejs.org/api/n-api.html)).
  - **Practical impact:** For PCM audio (< 0.8 MB/s), a single `memcpy` into V8 takes microseconds and is negligible. The widely assumed "zero-copy advantage" of in-process `.node` addons over IPC **does not actually exist for `Buffer` handoff into V8 in Electron 21+**.
- **Backpressure:** Both `napi_create_threadsafe_function` and `napi-rs`'s `ThreadsafeFunction` default to `max_queue_size = 0` (**unbounded**, risking OOM if JS stalls). Production audio pipelines must configure a finite `max_queue_size` (e.g., 50–100 chunks = 1–2 seconds) and call with **`NonBlocking`** mode (`napi_tsfn_nonblocking` / `ThreadsafeFunctionCallMode::NonBlocking`) from the non-RT drain thread so queue-full returns `napi_queue_full` cleanly instead of deadlocking ([NAPI-RS ThreadsafeFunction docs](https://napi.rs/docs/concepts/threadsafe-function)).

#### C. Future Screenshare Video Frames: `IOSurface`, POSIX Shared Memory & VideoToolbox
Because Electron's V8 Memory Cage blocks zero-copy external buffers into JS *and* copying 250–1,000 MB/s of raw BGRA through either V8 or UDS burns unacceptable CPU/memory:
- **Best pattern for recording/streaming:** Hardware-encode `CMSampleBuffer` frames directly in native code with **VideoToolbox** (H.264/HEVC) and stream compressed packets (0.5–2 MB/s) over UDS or `ThreadsafeFunction`.
- **Best pattern for live zero-copy preview:** Extract the kernel-backed `IOSurface` from ScreenCaptureKit's `CVPixelBuffer` (`CVPixelBufferGetIOSurface`) and pass only the 32-bit `IOSurfaceID` + metadata across IPC (or a POSIX `shm_open`/`mmap` ring buffer for CPU-accessible frames), resolving it via `IOSurfaceLookup` in the consumer. Both patterns work cleanly from either a Swift sidecar or a `.node` addon.

---

## 3. Electron / Node ABI Stability

| Architecture | ABI Surface | Behavior Across Electron Major Upgrades | SDK Consumer Install Experience |
| :--- | :--- | :--- | :--- |
| **1. Standalone Swift Sidecar** | POSIX process + wire protocol (UDS/stdio) | **100% decoupled.** Zero rebuilds across Node, V8, or Electron upgrades for the lifetime of macOS arm64 ABI. | Prebuilt signed Mach-O binary bundled in npm package (`optionalDependencies` for `darwin-arm64`). Zero native toolchain required. |
| **2. Rust `napi-rs` `.node`** | Pure C Node-API (`node_api.h`, N-API v8/v9) | **ABI-stable across Node & Electron upgrades** without recompilation ([Node-API ABI stability](https://nodejs.org/api/n-api.html), [Electron Native Node Modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)). | First-class prebuilt `.node` distribution via `@scope/pkg-darwin-arm64` npm `optionalDependencies` (`@napi-rs/cli`). Zero `node-gyp`/Xcode required for consumers. |
| **3. Obj-C++ / Swift `.node`** | Pure C Node-API (`node-addon-api` or `node-swift`) | **ABI-stable** *only* if strictly restricted to `node_api.h` (never `#include <v8.h>` or `<node.h>`) and compiled with `NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED`. | `node-gyp`/`cmake-js` requires shipping prebuilds (`prebuildify` / platform packages) or consumers need Xcode CLT; `node-swift` ([`kabiroberai/node-swift`](https://github.com/kabiroberai/node-swift)) relies on SwiftPM + a smaller single-maintainer ecosystem with less battle-tested npm prebuild tooling than `napi-rs`. |

**Critical nuance:** Pure Node-API eliminates the historic `electron-rebuild` nightmare on Electron upgrades, so **both** `napi-rs` and pure-NAPI Obj-C++/Swift addons achieve strong ABI stability. However, **only the sidecar has zero coupling to the JS runtime**—it also supports non-Electron runtimes (Node.js, Bun, Deno, Tauri) without touching Node-API at all.

---

## 4. Packaging, `asarUnpack`, Developer ID Codesigning, Hardened Runtime & Notarization

### Apple Bundle Placement Rules (Important Sidecar Nuance)

Apple's [Placing content in a bundle](https://developer.apple.com/documentation/bundleresources/placing-content-in-a-bundle) and [Creating distribution-signed code for macOS](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-macos) enforce a strict separation between **code** and **data**:
- **Resources (`Contents/Resources/`)** are meant for non-executable data, assets, and scripts. Placing standalone Mach-O executables directly in `Contents/Resources/` violates Apple's bundle layout rules and is a common source of seal/notarization fragility.
- **Standalone helper executables** belong in **`Contents/MacOS/`** or **`Contents/Helpers/`** (or as a nested helper `.app` bundle inside `Contents/Helpers/`).
- **`.node` native addons** are dynamically loaded Mach-O bundles (`MH_BUNDLE`). Because Node cannot `dlopen()` inside an ASAR archive, they must be unpacked into `Contents/Resources/app.asar.unpacked/`. While technically under `Contents/Resources`, `@electron/osx-sign`'s recursive `walkAsync` discovers and signs `.node` and `.dylib` files inside `app.asar.unpacked` from the inside out ([`@electron/osx-sign`](https://github.com/electron/osx-sign)).

### Hardened Runtime Entitlements & Common Misconceptions

Notarization requires the **Hardened Runtime** (`--options runtime`) on **every** Mach-O executable in the `.app` bundle ([Hardened Runtime](https://developer.apple.com/documentation/security/hardened_runtime), [Configuring the Hardened Runtime](https://developer.apple.com/documentation/security/configuring_the_hardened_runtime)).

1. **Required entitlements for `meeting-capture-kit` host apps:**
   - `com.apple.security.cs.allow-jit` (`true`) — Required by Electron's V8 JIT engine.
   - `com.apple.security.device.audio-input` (`true`) — Required for microphone capture under Hardened Runtime ([Apple Entitlement Docs](https://developer.apple.com/documentation/bundleresources/entitlements/com_apple_security_device_audio-input)). **Must be signed onto both the main `.app` and any helper binary/utility process that opens audio input.**
2. **Entitlements you should *NOT* blindly add:**
   - **`com.apple.security.cs.disable-library-validation`**: Often cargo-culted in Electron blog posts for sidecars, this entitlement only controls in-process `dlopen()` of dynamic libraries signed by a *different* Team ID ([`com.apple.security.cs.disable-library-validation`](https://developer.apple.com/documentation/bundleresources/entitlements/com_apple_security_cs_disable-library-validation)). If your build pipeline signs your `.node` addon or Swift sidecar with the host app's own Developer ID certificate (which `@electron/osx-sign` and `electron-builder` do automatically), **`disable-library-validation` is NOT needed** and weakens security posture.
   - **`com.apple.security.cs.allow-unsigned-executable-memory`**: Legacy flag from older Electron/V8 versions; modern Electron on Apple Silicon does not require it for standard V8 execution ([electron-builder macOS signing docs](https://www.electron.build/code-signing-mac)).

### Configuration Matrix: Electron Forge vs. `electron-builder`

#### Electron Forge (`@electron/osx-sign` v1+ & `@electron/notarize`)
- **`.node` addons:** Enable `@electron-forge/plugin-auto-unpack-natives` (unpacks `**/*.node` to `app.asar.unpacked` automatically) ([Electron Forge Auto Unpack Natives](https://www.electronforge.io/config/plugins/auto-unpack-natives)).
- **Swift sidecar binary:** Bundling via `packagerConfig.extraResource` places the binary in `Contents/Resources/` (works with `@electron/osx-sign`'s `walkAsync`, which signs Mach-O binaries in `Resources`, though moving it into `Contents/Helpers/` or `Contents/MacOS/` in a `postPackage` hook strictly satisfies Apple's bundle-layout spec).
- **Per-file signing (`optionsForFile`):** `@electron/osx-sign` v1+ replaced legacy flat options with `optionsForFile(filePath)` ([`@electron/osx-sign`](https://github.com/electron/osx-sign), [Electron Forge macOS Code Signing](https://www.electronforge.io/guides/code-signing/code-signing-macos)):
  ```js
  osxSign: {
    optionsForFile: (filePath) => {
      if (filePath.endsWith('meeting-capture-helper')) {
        return {
          hardenedRuntime: true,
          entitlements: 'build/entitlements.helper.plist', // audio-input only (no allow-jit needed)
        };
      }
      return {
        hardenedRuntime: true,
        entitlements: 'build/entitlements.mac.plist', // allow-jit + audio-input
      };
    },
  },
  osxNotarize: {
    tool: 'notarytool',
    appleApiKey: process.env.APPLE_API_KEY,
    appleApiKeyId: process.env.APPLE_API_KEY_ID,
    appleApiIssuer: process.env.APPLE_API_ISSUER,
  }
  ```
  ([`@electron/notarize`](https://github.com/electron/notarize))

#### `electron-builder`
- **`.node` addons:** `asarUnpack: ["node_modules/**/*.node"]` (usually automatic for `.node` files, explicit config recommended for prebuilt optional packages).
- **Swift sidecar binary:** Prefer **`extraFiles`** targeting `Contents/Helpers/` (or `Contents/MacOS/`) over `extraResources` (`Contents/Resources/`) to conform strictly to Apple's bundle structure rules:
  ```yaml
  mac:
    hardenedRuntime: true
    entitlements: build/entitlements.mac.plist
    entitlementsInherit: build/entitlements.inherit.plist # must include com.apple.security.device.audio-input!
    extendInfo:
      NSAudioCaptureUsageDescription: "Captures system audio during meetings."
      NSMicrophoneUsageDescription: "Captures microphone audio during meetings."
  extraFiles:
    - from: node_modules/@meeting-capture-kit/darwin-arm64/bin/meeting-capture-helper
      to: Contents/Helpers/meeting-capture-helper
  ```
- **Crucial SDK Packaging Friction Difference:** For an open-source SDK consumed by downstream Electron apps, a **`.node` addon** integrates almost zero-config (Forge's `auto-unpack-natives` and `electron-builder`'s default `.node` unpack handle it out of the box), whereas a **sidecar binary** requires documenting `extraFiles`/`extraResource` copying + helper entitlement signing (or shipping a tiny Forge/builder helper plugin) so consumers don't ship an un-entitled helper that silently fails microphone capture.

---

## 5. Crash Isolation, Hang Resilience & Recovery

Native macOS audio and accessibility APIs are uniquely prone to runtime faults outside an SDK's direct control: CoreAudio HAL (`coreaudiod`) restarts/deadlocks on Bluetooth HFP/A2DP profile switches (AirPods joining a call), malformed third-party audio drivers, ScreenCaptureKit stream invalidations during Mission Control space switches or sleep/wake, and Accessibility (`AXUIElement`) IPC timeouts when target apps hang.

| Architecture | Native Crash (`SIGSEGV`/`SIGABRT`/Swift `fatalError`) | Native Hang / CoreAudio HAL Deadlock | Recovery Strategy |
| :--- | :--- | :--- | :--- |
| **1. Standalone Swift Sidecar** | **Isolated.** Only the helper PID exits; Electron receives `exit` event immediately. | **Isolated.** Electron detects missed heartbeat over UDS, sends `SIGKILL`, and respawns. | Exponential-backoff supervisor in Electron main process; zero UI disruption or unsaved state loss. |
| **2. Rust `napi-rs` `.node` (Main Process)** | **Fatal to entire app.** A Rust `panic!` across FFI or an Obj-C exception/segfault crashes Electron's main process. | If called on main thread, freezes all Electron windows & IPC; background Rust threads cannot be safely force-killed without leaking resources. | Must catch panics at FFI boundary and move all Apple calls off main thread—cannot recover from C/Obj-C segfaults or deadlocked Apple framework threads. |
| **3. Swift / Obj-C++ `.node` (Main Process)** | **Fatal to entire app.** Uncaught Obj-C `NSException`, Swift `fatalError`/`preconditionFailure`, or bad pointer terminates Electron main process. | Same as above; additionally shares Electron's `NSApplication` / `CFRunLoopMain`, so any main-actor/RunLoop contention stalls Electron UI IPC. | Cannot recover from fatal native crashes inside main process. |
| **Hybrid: `.node` Addon inside Electron `utilityProcess.fork()`** | **Isolated.** Main process catches `app` `'child-process-gone'` (`type: 'Utility', reason: 'crashed'`) and restarts the worker ([`utilityProcess`](https://www.electronjs.org/docs/latest/api/utility-process)). | **Isolated.** Main process calls `child.kill()` and forks a new utility process. | Combines `.node` packaging ergonomics with process isolation—**however**, spawns Chromium's `YourApp Helper (Plugin).app` (higher memory footprint than a ~2 MB Swift CLI, must inherit `com.apple.security.device.audio-input`, and must leave `disclaim: false` to preserve parent `.app` TCC attribution). |

---

## 6. Real-World Precedent & Recommendation for `meeting-capture-kit`

### Real-World macOS Electron Capture Architectures
- **[`makeusabrew/audiotee`](https://github.com/makeusabrew/audiotee) + [`makeusabrew/audioteejs`](https://github.com/makeusabrew/audioteejs):** Standalone Swift CLI using macOS 14.2+ Core Audio Process Taps (`AudioHardwareCreateProcessTap`), spawned by Node/Electron as a child process streaming raw PCM over pipes.
- **Screenpipe & Granola-class meeting recorders:** Run native Swift/Rust capture engines out-of-process from the Electron UI shell to isolate CoreAudio/ScreenCaptureKit/AX crashes and avoid coupling to Electron's Node/V8 ABI.
- **Recall.ai Desktop Recording SDK (`@recallai/desktop-sdk`):** Ships prebuilt native modules loaded in Electron's main process for turnkey Electron ergonomics (and recommends a Node sidecar only for non-Node shells like Tauri).

### Concrete Architectural Recommendation for `meeting-capture-kit`

1. **Primary Recommendation: Standalone Swift Helper Sidecar over `AF_UNIX` Unix Domain Socket** (with Electron main-process TCC preflight/prompting via `systemPreferences`).
   - **Why it wins for an open-source macOS 14.2+ capture SDK:**
     - **First-class access to rapidly evolving macOS 14.2+/15 APIs** (`CATapDescription`, `AudioHardwareCreateProcessTap`, `ScreenCaptureKit`, `AVFoundation`, `AXUIElement`, and future `VideoToolbox` H.264/HEVC encoding) without maintaining brittle `objc2`/`cidre` or Obj-C++ FFI bindings.
     - **True crash and CoreAudio HAL hang isolation**—essential for a meeting recorder where Bluetooth audio route switches and third-party audio drivers regularly stall `coreaudiod`.
     - **Zero Node/Electron ABI coupling**—works across every Electron release (and Node/Bun/Tauri) without recompilation, and pays no real throughput penalty because Electron's V8 Memory Cage already prevents zero-copy `Buffer` transfers in `.node` addons.
   - **Required Engineering Guardrails:**
     - Place the helper in `Contents/Helpers/` (or `Contents/MacOS/`), never inside `app.asar`; provide copy-pasteable configs (and ideally a small helper plugin) for both Electron Forge (`optionsForFile`) and `electron-builder` (`extraFiles` + `entitlementsInherit`).
     - Always spawn via `child_process.spawn` without disclaiming responsibility; sign the helper with Hardened Runtime + `com.apple.security.device.audio-input` using the host app's Developer ID.
     - Use a lock-free SPSC ring buffer inside `AudioDeviceIOProc` drained by a non-RT thread over a framed `AF_UNIX` socket (keeping `stdout`/`stderr` strictly for structured logs/diagnostics).
     - Initiate Accessibility checks/prompts from Electron's main process (`systemPreferences.isTrustedAccessibilityClient`).

2. **Strong Alternative (if single-PID TCC + zero-config `npm install` outweigh crash isolation and Swift ergonomics):** **Objective-C++ (`node-addon-api`) + Swift Static Library `.node` Addon** (or **`napi-rs` + `cidre`** if the team is already Rust-first), optionally hosted inside **`utilityProcess.fork()`** (`disclaim: false`) when crash isolation is needed.
   - Avoid `node-swift` as the primary foundation for a public SDK today unless you are willing to own SwiftPM-to-prebuild `.node` distribution tooling; if choosing `.node`, prefer prebuilt `node-addon-api` (`.mm` bridging to Swift) or `napi-rs` (`@napi-rs/cli` prebuilds) compiled with `NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED` and bounded `NonBlocking` `ThreadsafeFunction` queues.

---

## Primary Sources

- **Apple Developer Documentation**
  - [Capturing system audio with Core Audio taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps)
  - [`NSAudioCaptureUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsaudiocaptureusagedescription)
  - [`NSMicrophoneUsageDescription`](https://developer.apple.com/documentation/bundleresources/information_property_list/nsmicrophoneusagedescription)
  - [Hardened Runtime](https://developer.apple.com/documentation/security/hardened_runtime) & [Configuring the Hardened Runtime](https://developer.apple.com/documentation/security/configuring_the_hardened_runtime)
  - [`com.apple.security.device.audio-input`](https://developer.apple.com/documentation/bundleresources/entitlements/com_apple_security_device_audio-input)
  - [`com.apple.security.cs.disable-library-validation`](https://developer.apple.com/documentation/bundleresources/entitlements/com_apple_security_cs_disable-library-validation)
  - [Placing content in a bundle](https://developer.apple.com/documentation/bundleresources/placing-content-in-a-bundle)
  - [Creating distribution-signed code for macOS](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-macos)
  - [Packaging Mac software for distribution](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)
  - [TN3127: Inside Code Signing: Requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)
  - [`AXIsProcessTrusted`](https://developer.apple.com/documentation/applicationservices/1460720-axisprocesstrusted)
- **Electron, Electron Forge, & `electron-builder`**
  - [Electron and the V8 Memory Cage](https://www.electronjs.org/blog/v8-memory-cage)
  - [Electron `utilityProcess` API](https://www.electronjs.org/docs/latest/api/utility-process)
  - [Electron `systemPreferences` API](https://www.electronjs.org/docs/latest/api/system-preferences)
  - [Electron Native Node Modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)
  - [`@electron/osx-sign`](https://github.com/electron/osx-sign) & [`@electron/notarize`](https://github.com/electron/notarize)
  - [Electron Forge: Signing a macOS App](https://www.electronforge.io/guides/code-signing/code-signing-macos) & [Auto Unpack Natives Plugin](https://www.electronforge.io/config/plugins/auto-unpack-natives)
  - [`electron-builder`: macOS Code Signing](https://www.electron.build/code-signing-mac)
- **Node-API, Rust (`napi-rs`), & Swift Bridges**
  - [Node.js Node-API Documentation](https://nodejs.org/api/n-api.html)
  - [`nodejs/node-addon-api`](https://github.com/nodejs/node-addon-api)
  - [NAPI-RS: Buffer](https://napi.rs/docs/concepts/buffer) & [ThreadsafeFunction](https://napi.rs/docs/concepts/threadsafe-function)
  - [`madsmtm/objc2`](https://github.com/madsmtm/objc2) & [`yury/cidre`](https://github.com/yury/cidre)
  - [`kabiroberai/node-swift`](https://github.com/kabiroberai/node-swift)
  - [`makeusabrew/audiotee`](https://github.com/makeusabrew/audiotee) & [`makeusabrew/audioteejs`](https://github.com/makeusabrew/audioteejs)

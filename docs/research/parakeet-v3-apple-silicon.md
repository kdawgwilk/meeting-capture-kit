# Local NVIDIA Parakeet v3 Inference Runtimes on Apple Silicon

**Scope:** Architecture, runtime comparison, streaming strategy, model packaging, licensing, and Electron integration for `@meeting-capture-kit/transcribe-parakeet` (MIT-licensed Transcription Provider targeting macOS 14.2+ on Apple Silicon).

---

## 1. Model Baseline: `nvidia/parakeet-tdt-0.6b-v3`

NVIDIA's [`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) is a 600M-parameter multilingual Automatic Speech Recognition (ASR) model built on a **FastConformer encoder** with a **Token-and-Duration Transducer (TDT)** decoder:

- **Multilingual coverage:** Supports **25 European languages** with automatic language detection (no manual language prompt required) ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).
- **TDT decoding efficiency:** Unlike standard RNN-T transducers that step one acoustic frame at a time, the TDT head jointly predicts each text token and its acoustic frame duration, skipping frames during decoding to dramatically reduce decoder steps and latency ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).
- **Native formatting & timestamps:** Trained on datasets including Granary and NeMo ASR Set 3.0 that preserve **native punctuation and capitalization**, while the TDT duration head supplies **native token- and word-level start/end timestamps** without a separate forced-alignment model ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).
- **Audio input & context limits:** Expects 16 kHz mono audio; handles up to **24 minutes** in a single pass with full attention (tested on A100 80 GB) and up to **3 hours** with local attention ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).
- **License:** **CC-BY-4.0** (permits commercial and open-source use with attribution) ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).

---

## 2. How VoiceInk Runs NVIDIA Parakeet v3 on macOS

[`Beingpax/VoiceInk`](https://github.com/Beingpax/VoiceInk) is an open-source macOS dictation app that runs local ASR via both `whisper.cpp` and NVIDIA Parakeet models:

- **Underlying Engine (`FluidAudio`):** Rather than writing custom CoreML inference or running ONNX/Python, VoiceInk pulls in [`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio) via Swift Package Manager as its native Apple Silicon Parakeet backend ([`Beingpax/VoiceInk`](https://github.com/Beingpax/VoiceInk), [`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)).
- **Service Architecture:** VoiceInk wraps FluidAudio inside [`VoiceInk/Services/ParakeetTranscriptionService.swift`](https://github.com/Beingpax/VoiceInk/blob/main/VoiceInk/Services/ParakeetTranscriptionService.swift), delegating model download/caching (`AsrModels` stored under macOS `Application Support`), local CoreML inference (`AsrManager`), and voice activity / silence handling (`VadManager`) to FluidAudio ([`Beingpax/VoiceInk`](https://github.com/Beingpax/VoiceInk)).
- **Model Files:** Uses FluidInference's pre-compiled CoreML model bundle ([`FluidInference/parakeet-tdt-0.6b-v3-coreml`](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml)) executed primarily on the **Apple Neural Engine (ANE)** and CPU ([`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)).
- **Critical License Boundary:** VoiceInk's application source code is licensed under **GPL-3.0** (with paid commercial prebuilt binaries), whereas its underlying ASR engine **`FluidInference/FluidAudio` is licensed under Apache-2.0** ([`Beingpax/VoiceInk`](https://github.com/Beingpax/VoiceInk), [`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)). Because `meeting-capture-kit` is MIT-licensed, **do not copy any code from VoiceInk**; integrate directly against `FluidAudio` (Apache-2.0) or `sherpa-onnx` (Apache-2.0).

---

## 3. Runtime Comparison on Apple Silicon (macOS 14.2+)

| Dimension | FluidAudio (Swift + CoreML) | `sherpa-onnx` / `sherpa-onnx-node` (C++ / ONNX Runtime) | MLX (`parakeet-mlx` / `mlx-audio-swift`) |
| :--- | :--- | :--- | :--- |
| **Primary Repo** | [`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio) | [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx) / [`sherpa-onnx-node`](https://www.npmjs.com/package/sherpa-onnx-node) | [`senstella/parakeet-mlx`](https://github.com/senstella/parakeet-mlx) / [`Blaizzy/mlx-audio-swift`](https://github.com/Blaizzy/mlx-audio-swift) |
| **Runtime License** | **Apache-2.0** | **Apache-2.0** | **Apache-2.0** (`parakeet-mlx`) / **MIT** (`mlx-audio-swift`, `mlx-swift`) |
| **Compute Target** | **Apple Neural Engine (ANE)** + CPU | **CPU** (recommended) or CoreML EP (buggy RAM spikes) | **Apple Silicon GPU (Metal)** |
| **Typical Speed (RTFx)** | **~110x–150x+** batch (M4 Pro; scales across M1–M4) | **>10x+** (RTF `< 0.1` on CPU INT8) | **~52x–55x** FP32/FP16; **~54x–70x** quantized |
| **Download / Disk Size** | **~480–600 MB** (`int8` encoder + `fp16` decoder/joiner `.mlmodelc`); ~220 MB 2-bit Redux (macOS 15+) | **~464 MB** `.tar.bz2` (**~665 MB** extracted INT8 ONNX) | **2.51 GB** FP32 (`model.safetensors`); **~0.3–0.4 GB** community 4/8-bit |
| **Runtime Memory** | Low ANE/CPU overhead; ~600 MB–1.5 GB typical (up to ~3 GB peak on long/full buffers) | **~600 MB–1.4 GB** on CPU INT8; **2.9–4.2 GB spike** on CoreML EP | **~1.4–2.5 GB** FP32/FP16; ~0.5–1 GB quantized |
| **GPU Contention During Video Calls** | **None** (runs on ANE) | **None** (runs on CPU) | **High** (competes with WebRTC video decode + Chromium GPU) |
| **Built-in Silero VAD** | Yes (`VadManager` + CoreML Silero) | Yes (`VoiceActivityDetector` + `silero_vad.onnx`) | External (must pair separately) |
| **Word/Token Timestamps** | Yes (`tokenTimings` / `TokenTiming`) | Yes (`tokens`, `timestamps`, `durations`) | Yes |
| **Electron Hosting Model** | Swift helper binary (IPC) or co-hosted in `@meeting-capture-kit/native` | Prebuilt Node-API addon (`sherpa-onnx-darwin-arm64`) in Electron `utilityProcess` | Python sidecar (heavy) or Swift helper requiring full `xcodebuild` + `.metallib` |

### Runtime Deep-Dives

#### A. FluidAudio (Swift + CoreML / ANE)
- Targets **macOS 14.0+ / iOS 17.0+** via Swift Package Manager, aligning directly with `meeting-capture-kit`'s macOS 14.2+ baseline ([`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)).
- Pre-compiled `.mlmodelc` pipeline from [`FluidInference/parakeet-tdt-0.6b-v3-coreml`](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml) splits inference into specialized subgraphs:
  - `Melspectrogram_15s.mlmodelc` (~622 KB)
  - `Encoder_v2.mlmodelc` / `Encoder.mlmodelc` (`int8` linear per-channel quantized, **~595 MB**)
  - `Decoder.mlmodelc` / `ParakeetDecoder.mlmodelc` (`fp16`, **~36.7 MB**)
  - `JointDecisionv3.mlmodelc` (`fp16`, **~12.7 MB**)
- Offloading the FastConformer encoder to the ANE yields ~110x–150x+ RTFx on M4 Pro (1 minute of audio in ~0.4–0.5s) while keeping CPU and GPU headroom free for live video conferencing and screen/audio capture ([`FluidInference/parakeet-tdt-0.6b-v3-coreml`](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml), [`FluidAudio Benchmarks.md`](https://github.com/FluidInference/FluidAudio/blob/main/Documentation/Benchmarks.md)).
- Includes native CoreML Silero VAD ([`FluidInference/silero-vad-coreml`](https://huggingface.co/FluidInference/silero-vad-coreml)) and `tokenTimings` alignment. Note that FluidAudio's full-attention CoreML encoder uses a **fixed 15-second (240,000 samples @ 16 kHz) window**; longer inputs are chunked with overlap (`SlidingWindowAsrManager`), and developers have tracked edge cases around opening-window blanks and 11s–13s seam boundaries when using sliding-window streaming ([`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)).

#### B. `sherpa-onnx` / `sherpa-onnx-node` (ONNX Runtime)
- Ships prebuilt Node-API binaries via [`sherpa-onnx-node`](https://www.npmjs.com/package/sherpa-onnx-node) and [`sherpa-onnx-darwin-arm64`](https://www.npmjs.com/package/sherpa-onnx-darwin-arm64) with zero C++ or Swift compilation required ([`k2-fsa.github.io/sherpa/onnx/`](https://k2-fsa.github.io/sherpa/onnx/)).
- Loads NVIDIA Parakeet TDT v3 through `OfflineRecognizer` with `modelType: "nemo_transducer"` using the official INT8 package ([`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8)): `encoder.int8.onnx` (652 MB), `decoder.int8.onnx` (11.8 MB), `joiner.int8.onnx`, and `tokens.txt` (~464 MB `.tar.bz2` archive from [`k2-fsa/sherpa-onnx` releases](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2)).
- **CoreML Execution Provider caveat:** While ONNX Runtime exposes `provider: "coreml"`, users on macOS report severe initialization RAM spikes (**2.9 GB – 4.2 GB**) and inconsistent speedups on NeMo Transducer graphs due to dynamic shapes and ANE fallback ops ([`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx)). **Multi-threaded CPU (`provider: "cpu"`)** is the stable production configuration (~600 MB–1.4 GB RAM, RTF `< 0.1`).
- **Electron macOS gotchas:**
  1. Dynamic library loading requires resolving `.dylib` files inside `sherpa-onnx-darwin-arm64` (unpacked outside `app.asar` with proper rpath/`DYLD_LIBRARY_PATH` and macOS codesigning).
  2. Synchronous `recognizer.decode(stream)` calls must run in an Electron `utilityProcess` (or Worker Thread) with bounded `numThreads` (e.g., 2–4) so the main-process event loop never stalls.
  3. On some macOS Electron builds, ONNX Runtime's CPU memory arena can hit native allocator traps; `sherpa-onnx` issues document disabling it via `EnableCpuMemArena=0` in the provider config if triggered ([`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx)).

#### C. MLX (`parakeet-mlx` / `mlx-audio-swift` / `mlx-swift`)
- [`senstella/parakeet-mlx`](https://github.com/senstella/parakeet-mlx) (Python, Apache-2.0) and [`Blaizzy/mlx-audio-swift`](https://github.com/Blaizzy/mlx-audio-swift) (Swift, MIT) run [`mlx-community/parakeet-tdt-0.6b-v3`](https://huggingface.co/mlx-community/parakeet-tdt-0.6b-v3) (2.51 GB FP32 `model.safetensors`, plus community 4-bit/8-bit variants) on the Apple Silicon Metal GPU at ~52x–70x RTFx.
- `parakeet-mlx` notably implements incremental streaming (`model.transcribe_stream(context_size=(256, 256), depth=1)`) that bounds local-attention context and distinguishes finalized vs. draft tokens ([`senstella/parakeet-mlx`](https://github.com/senstella/parakeet-mlx)).
- **Why MLX is a weaker fit for an Electron meeting SDK:**
  1. **Metal GPU contention:** Running continuous ASR on the GPU competes directly with Meet/Zoom/Teams video decoding, virtual backgrounds, and Electron's Chromium compositor.
  2. **Packaging friction:** Python `parakeet-mlx` requires bundling a Python runtime; Swift [`ml-explore/mlx-swift`](https://github.com/ml-explore/mlx-swift) **cannot compile Metal shaders with `swift build` alone** (producing `MLX error: Failed to load the default metallib` at runtime) and requires full Xcode (`xcodebuild` / `xcrun metal` + `xcrun metallib`) plus shipping `default.metallib` alongside the binary ([`ml-explore/mlx-swift`](https://github.com/ml-explore/mlx-swift)).
  3. Some community MLX ports have also required explicit decoder context-conditioning tokens (`<|startofcontext|>`, `<|pnc|>`, `<|itn|>`) to preserve native v3 punctuation and casing ([`Blaizzy/mlx-audio`](https://github.com/Blaizzy/mlx-audio)).

---

## 4. Real-Time Streaming vs. VAD-Segmented Chunked Inference

### Is `parakeet-tdt-0.6b-v3` natively streaming?
**No.** `nvidia/parakeet-tdt-0.6b-v3` is an **offline (non-streaming) FastConformer-TDT model** ([`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)). True incremental streaming in the Parakeet family requires separate cache-aware streaming models (e.g., FluidAudio's `Parakeet Realtime EOU 120M` model), which trade away v3's 0.6B accuracy and 25-language coverage ([`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio)).

### Recommended Pseudo-Streaming Architecture for `meeting-capture-kit`
Because `parakeet-tdt-0.6b-v3` runs **10x–150x faster than real time** on Apple Silicon, **Silero VAD–segmented chunking with periodic partial re-decoding** delivers low-latency live transcripts without sacrificing offline accuracy:

1. **VAD Pairing — Silero VAD (MIT):**
   - Use [`snakers4/silero-vad`](https://github.com/snakers4/silero-vad) (MIT license) via [`FluidInference/silero-vad-coreml`](https://huggingface.co/FluidInference/silero-vad-coreml) (CoreML, 256 ms hop with streaming hysteresis in FluidAudio's `VadManager`) or [`silero_vad.onnx`](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx) (~2 MB in `sherpa-onnx`).
   - Run **two independent VAD state machines**—one on the `microphone` track (**Local Participant**) and one on the `system` track (**Remote Participant**)—sharing a **single loaded Parakeet v3 model instance** behind a serialized inference queue (avoiding 2x RAM usage).
2. **Partial & Final Transcript Emission:**
   - **While speech is active:** Accumulate 16 kHz mono PCM frames in the track's utterance buffer. Every ~0.8–1.5s of newly accumulated speech, run a fast decode on the current buffer (takes ~20–150 ms depending on runtime) and emit a `transcript` event with `isFinal: false` (optionally stabilizing prefixes via local agreement across consecutive decodes).
   - **On VAD speech-end (e.g., 400–600 ms trailing silence) or max-utterance cap (12–14s):** Run a final decode and emit `isFinal: true` with word-level timestamps (`tokenTimings` in FluidAudio or `tokens`/`timestamps`/`durations` in `sherpa-onnx`). Keeping the max-utterance cap under **14 seconds** avoids hitting FluidAudio's 15-second CoreML window boundary and eliminates cross-window seam artifacts.
3. **Speaker Alignment:** Word-level timestamps returned natively by TDT map directly onto `meeting-capture-kit`'s timestamped Accessibility **Speaker Events** on the `system` track to attribute utterances to specific Remote Participants.

---

## 5. Model Artifacts, Download Sizes, and License Compatibility (MIT)

| Artifact / Dependency | Primary Source | Precision / Format | Download Size | License | MIT SDK Compatible? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| NVIDIA Parakeet v3 (upstream) | [`nvidia/parakeet-tdt-0.6b-v3`](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | `.nemo` (BF16/FP32) | ~2.5 GB | **CC-BY-4.0** | Yes (attribution required) |
| CoreML weights (FluidInference) | [`FluidInference/parakeet-tdt-0.6b-v3-coreml`](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml) | `.mlmodelc` (`int8` enc / `fp16` dec+joint) | **~480–600 MB** | Repo tagged Apache-2.0; upstream weights **CC-BY-4.0** | Yes (include NVIDIA CC-BY-4.0 + Apache-2.0 notices) |
| ONNX INT8 weights (`sherpa-onnx`) | [`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8) / [GitHub Release `.tar.bz2`](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2) | ONNX INT8 (`encoder` 652 MB, `decoder` 11.8 MB, `joiner`, `tokens.txt`) | **~464 MB** compressed (~665 MB disk) | Upstream weights **CC-BY-4.0**; tooling Apache-2.0 | Yes (include NVIDIA CC-BY-4.0 + Apache-2.0 notices) |
| MLX weights (`mlx-community`) | [`mlx-community/parakeet-tdt-0.6b-v3`](https://huggingface.co/mlx-community/parakeet-tdt-0.6b-v3) | `model.safetensors` (FP32) | **2.51 GB** (~0.3–0.4 GB community Q4/Q8) | **CC-BY-4.0** | Yes (attribution required) |
| Silero VAD (CoreML / ONNX) | [`snakers4/silero-vad`](https://github.com/snakers4/silero-vad) / [`FluidInference/silero-vad-coreml`](https://huggingface.co/FluidInference/silero-vad-coreml) / [`silero_vad.onnx`](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx) | CoreML `.mlmodelc` or ONNX | **~2 MB** | **MIT** (CoreML wrapper Apache-2.0) | Yes |
| FluidAudio SDK | [`FluidInference/FluidAudio`](https://github.com/FluidInference/FluidAudio) | Swift Package | Source / compiled binary | **Apache-2.0** | Yes (include LICENSE/NOTICE) |
| `sherpa-onnx` / `sherpa-onnx-node` | [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx) | C++ / Node-API prebuilts | ~30–50 MB npm prebuilt | **Apache-2.0** | Yes (include LICENSE/NOTICE) |
| VoiceInk (reference only) | [`Beingpax/VoiceInk`](https://github.com/Beingpax/VoiceInk) | Swift macOS App | N/A | **GPL-3.0** | **NO — do not copy code** |

**Packaging Rule:** Never bundle 500 MB+ model weights inside the `@meeting-capture-kit/transcribe-parakeet` npm package. Download them on demand (with SHA verification and progress callbacks) into the host app's user data / cache directory, and include explicit **CC-BY-4.0 attribution to NVIDIA** plus **Apache-2.0 notices** in the package `NOTICE` and `README.md`.

---

## 6. Recommendation for `@meeting-capture-kit/transcribe-parakeet`

1. **Primary Architecture — Swift Native Helper Powered by `FluidAudio` (CoreML / ANE):**
   - Because `meeting-capture-kit` already targets **macOS 14.2+ Apple Silicon** and uses a Swift **Native Bridge** (`@meeting-capture-kit/native`), hosting Parakeet v3 via an Apache-2.0 **`FluidInference/FluidAudio`** Swift helper binary gives the best user experience during live calls: **ANE execution (zero GPU contention with video calls), minimal CPU draw, ~110x+ RTFx, native CoreML Silero VAD, and ~600 MB model download**.
   - Expose a clean framing protocol over stdio (or Unix domain socket) between `@meeting-capture-kit/transcribe-parakeet` (Node/Electron main process) and the Swift helper: binary PCM frames tagged with track (`microphone` | `system`) + capture timestamp -> NDJSON partial/final transcript events with word-level `tokenTimings`.
   - Keeping the Parakeet helper in its own process (separate from the ScreenCaptureKit/CoreAudio capture process or isolated via a dedicated queue) ensures model compilation/loading never drops audio frames in the Native Bridge.

2. **Secondary / Fallback Architecture — `sherpa-onnx-node` (CPU INT8 in Electron `utilityProcess`):**
   - If `@meeting-capture-kit/transcribe-parakeet` needs a **pure-npm, zero-Swift** distribution path (or future Linux/Windows portability), `sherpa-onnx-node` + `sherpa-onnx-darwin-arm64` + `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` + `silero_vad.onnx` is fully viable under Apache-2.0.
   - Guardrails required for Electron production stability: run inside an Electron `utilityProcess` (never on the main thread), force `provider: "cpu"` (avoid CoreML EP's 2.9–4.2 GB RAM spike), cap `numThreads` at 2–4, configure `asarUnpack` + dynamic library loading for `sherpa-onnx-darwin-arm64`, and validate `EnableCpuMemArena=0` under the target Electron version.

3. **Avoid MLX for v1:** Do not adopt `parakeet-mlx` (Python packaging burden) or `mlx-audio-swift` (GPU contention during video calls + `xcodebuild`/`.metallib` build constraints) as the default Electron Transcription Provider when CoreML/ANE via FluidAudio is both faster and thermally quieter on macOS.

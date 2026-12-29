# Third-party components

The author's [rights notice](../LICENSE) applies to original contributions. Each external component retains its own terms.

## Included in this revision

- The [MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision JavaScript bundle and WebAssembly runtime are unchanged from the earlier AgentsArt repository at `a5434b7`. They are now under [public/assets/mediapipe-tasks](../public/assets/mediapipe-tasks/). The [upstream license](../public/assets/mediapipe-tasks/LICENSE) includes Apache 2.0 and additional notices.
- The chat code references six emoji positions from a historical WeChat component. The [provenance note](../public/emoji/NOTICE.txt) identifies the version and the image. The image itself is excluded. Without it the chat displays the original bracketed text.

## External dependencies

[package.json](../package.json) and the [lockfile](../package-lock.json) identify the JavaScript packages, including p5.js, Vite and QuickJS for evaluation work. Installed packages are excluded. The Truss compiler and the Ollama application are external tools. The native quota executable was built from the [quota source](../native/quota/main.truss) for Apple silicon. Its compiler version and checksums are in the [build manifest](../native/quota/manifest.json).

The exhibition machine supplies Qwen3.5 4B through Ollama. No language model weights are distributed here.

## Files supplied locally for the mirror

The following files are absent from the current public tree. The digests identify the copies used in the studio. They convey no license to the files. The two landmark models are separate from the MediaPipe runtime. The depth worker uses ONNX Runtime Web 1.22.0. The depth model's upstream provenance has not been confirmed.

| Path relative to the project root | SHA-256 |
| --- | --- |
| `public/assets/mediapipe-tasks/models/face_landmarker.task` | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| `public/assets/mediapipe-tasks/models/pose_landmarker_lite.task` | `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a` |
| `public/models/depth-small-fp16.onnx` | `2df6223f206b5164e21f664ace61dabeb9bb6a49b8b5a3e00510b4807d0f5b04` |
| `public/mirror-runtime/ort/ort-wasm-simd-threaded.jsep.mjs` | `1cbcba8f2c769c1eecbab66a1b1e55ef11704515bf4306373e3db3c37cf6dcd8` |
| `public/mirror-runtime/ort/ort-wasm-simd-threaded.jsep.wasm` | `b45970d0632383a057c27ca5b660b216f8e00c17cf8db9f6207b5e4abc839368` |
| `public/mirror-runtime/ort/ort.webgpu.min.mjs` | `e131e81c9324807e1e6f9103e8f8e936112827dcc9993cde9407a333b1f07ae0` |

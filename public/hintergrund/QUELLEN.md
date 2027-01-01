# Herkunft der Dateien für die Hintergrund-Erkennung

Die Erkennung hat drei Stufen. Welche ein Rechner schafft, misst die Seite, bevor sie große
Dateien lädt (siehe `src/client/hintergrund/stufe.js`):

- **Kleine Stufe (läuft überall):** das kleine Modell von MediaPipe auf dem Prozessor.
- **Feine Stufe (jede echte Grafikkarte):** das große Modell von MediaPipe über WebGL2.
- **Starke Stufe (nur mit schneller Grafikkarte):** das Modell MODNet auf der Grafikkarte
  (WebGPU), dazu die Rechenbibliothek ONNX Runtime Web.

| Datei | Herkunft | Lizenz |
|---|---|---|
| `selfie_segmenter.tflite` | Erkennungsmodell „Selfie Segmentation" von Google MediaPipe. Am 13.12.2026 geladen von `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite` (249 537 Bytes, SHA-256 `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b`) | Apache 2.0 |
| `selfie_multiclass.tflite` | Erkennungsmodell „Multi-class selfie segmentation“ (256 × 256) von Google MediaPipe. Am 01.01.2027 geladen von `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite` (16 371 837 Bytes, SHA-256 `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0`) | Apache 2.0 |
| `wasm/` | WebAssembly-Dateien aus dem npm-Paket `@mediapipe/tasks-vision` (0.10.14). `npm run build` kopiert sie hierher; sie gehören nicht ins Repository | Apache 2.0 |
| `modnet_fp32.onnx` | Erkennungsmodell MODNet („Real-Time Trimap-Free Portrait Matting via Objective Decomposition", Zhanghan Ke u. a., AAAI 2022). ONNX-Fassung des offiziellen Modells: Am 14.12.2026 geladen von `https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx` (25 888 640 Bytes, SHA-256 `07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9`). Die Lizenz gilt ausdrücklich auch für die Modelle: „The code, models, and demos in this repository (…) are released under the Apache License 2.0 license" (README des Projekts, `https://github.com/ZHKKKe/MODNet`, gelesen am 13.12.2026) | Apache 2.0 |
| `ort/` | ONNX Runtime Web 1.22.0 aus dem gleichnamigen npm-Paket, nur der Teil für WebGPU: `ort.webgpu.min.mjs` (357 582 Bytes, SHA-256 `e131e81c9324807e1e6f9103e8f8e936112827dcc9993cde9407a333b1f07ae0`), `ort-wasm-simd-threaded.jsep.mjs` (44 677 Bytes, `1cbcba8f2c769c1eecbab66a1b1e55ef11704515bf4306373e3db3c37cf6dcd8`), `ort-wasm-simd-threaded.jsep.wasm` (21 872 216 Bytes, `b45970d0632383a057c27ca5b660b216f8e00c17cf8db9f6207b5e4abc839368`). `npm run build` kopiert sie hierher; sie gehören nicht ins Repository | MIT |

### Fertige Lösungen zum Vergleichen (seit 0.12.0)

Im Fenster „Hintergrund" unter „Filter" lassen sich statt der eigenen Erkennung vier fertige
Lösungen aus dem Netz wählen. Auch sie rechnen im Browser, und alle ihre Dateien kommen vom
eigenen Server. Eingebunden sind sie in `src/client/hintergrund/index.js`.

| Lösung | Dateien und Herkunft | Lizenz |
|---|---|---|
| **LiteMatte** von discipulab | `litematte/modell/` aus dem npm-Paket `litematte` (0.1.1, `https://github.com/discipulab/LiteMatte`), `litematte/wasm/` aus `@tensorflow/tfjs-backend-wasm` (4.22.0). `npm run build` kopiert beide; sie gehören nicht ins Repository | LiteMatte MIT (das Modell liegt im Paket, die Lizenz nennt es nicht eigens), TensorFlow.js Apache 2.0 |
| **Robust Video Matting** von ByteDance (Shanchuan Lin u. a., WACV 2022) | `rvm_mobilenetv3_fp32.onnx`. Am 01.01.2027 geladen von `https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx` (14 975 696 Bytes, SHA-256 `88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828`) und **geändert**, siehe unten (14 975 696 Bytes, SHA-256 `9e6ed25bc24ac9e9ee2b14e510a31abfa69a0b734875371df8f7a05c817bb235`). Es rechnet mit der ONNX Runtime aus `ort/` | **GPL 3.0** |
| **LiveKit** | npm-Paket `@livekit/track-processors` (0.9.0, `https://github.com/livekit/track-processors-js`) mit `selfie_segmenter.tflite` und `wasm/` von oben | Apache 2.0 |
| **Twilio** | `twilio/` aus dem npm-Paket `@twilio/video-processors` (3.2.2, `https://github.com/twilio/twilio-video-processors.js`). `npm run build` kopiert es; es gehört nicht ins Repository | BSD 3-Clause |

**Änderung an Robust Video Matting** (01.01.2027, für Meet): In drei Rechenschritten der
Modelldatei (`AveragePool`) steht `ceil_mode` auf 0 statt auf 1, denn die ONNX Runtime kann das
Aufrunden auf der Grafikkarte nicht. Meet gibt dem Modell nur Bilder, bei denen dabei nichts zu
runden ist. Sonst ist die Datei unverändert; die geänderte Datei steht wie das Original unter der
GPL 3.0 und ist zugleich ihre bearbeitbare Form.

**Warum genau die Fassung 1.22.0 der Rechenbibliothek:** Neuere Fassungen (gemessen an
1.31.1, 14.12.2026) rechnen MODNet auf WebGPU falsch, ältere (1.20.1) und 1.22.0 richtig.
Deshalb steht die Fassung in `package.json` ohne Spielraum.

Der Browser lädt alles vom eigenen Server, nicht von einem CDN. Die Dateien der starken Stufe
(ORT und MODNet, zusammen rund 49 MB) lädt er erst, wenn der Kurztest der Grafikkarte die
starke Stufe empfiehlt.

Die Lizenztexte liegen in `lizenzen/`:

| Datei | Zuständigkeit |
|---|---|
| `lizenzen/MODNet-LICENSE.txt` | Apache 2.0, Lizenztext des MODNet-Projekts (`https://github.com/ZHKKKe/MODNet/blob/master/LICENSE`) |
| `lizenzen/mediapipe-LICENSE.txt` | Apache 2.0, Lizenztext des MediaPipe-Projekts (`https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE`) |
| `lizenzen/onnxruntime-LICENSE.txt` | MIT, ONNX Runtime, „Copyright (c) Microsoft Corporation" (`https://github.com/microsoft/onnxruntime/blob/v1.22.0/LICENSE`) |
| `lizenzen/LiteMatte-LICENSE.txt` | MIT, LiteMatte, „Copyright (c) 2026 discipulab" (`https://github.com/discipulab/LiteMatte/blob/main/LICENSE`) |
| `lizenzen/RobustVideoMatting-LICENSE.txt` | GPL 3.0, gilt für `rvm_mobilenetv3_fp32.onnx` (`https://github.com/PeterL1n/RobustVideoMatting/blob/master/LICENSE`) |
| `lizenzen/livekit-track-processors-LICENSE.txt` | Apache 2.0, aus dem Paket `@livekit/track-processors` |
| `lizenzen/twilio-video-processors-LICENSE.txt` | BSD 3-Clause und Hinweise auf Fremdbestandteile, aus dem Paket `@twilio/video-processors` |
| `lizenzen/tensorflowjs-LICENSE.txt` | Apache 2.0, TensorFlow.js (`https://github.com/tensorflow/tfjs/blob/master/LICENSE`) |
| `lizenzen/onnxruntime-ThirdPartyNotices.txt` | Hinweise auf Fremdbestandteile von ONNX Runtime (`https://github.com/microsoft/onnxruntime/blob/v1.22.0/ThirdPartyNotices.txt`) |

Die Hintergrundbilder in `public/hintergruende/` sind am Rechner berechnet
(`npm run hintergruende`), es steckt keine fremde Grafik darin.

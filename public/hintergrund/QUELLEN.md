# Herkunft der Dateien für die Hintergrund-Erkennung

| Datei | Herkunft | Lizenz |
|---|---|---|
| `selfie_segmenter.tflite` | Erkennungsmodell „Selfie Segmentation" von Google MediaPipe. Am 13.12.2026 geladen von `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite` (249 537 Bytes, SHA-256 `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b`) | Apache 2.0 |
| `wasm/` | WebAssembly-Dateien aus dem npm-Paket `@mediapipe/tasks-vision` (0.10.14). `npm run build` kopiert sie hierher; sie gehören nicht ins Repository | Apache 2.0 |

Der Browser lädt beides vom eigenen Server, nicht von einem CDN.

Die Hintergrundbilder in `public/hintergruende/` sind am Rechner berechnet
(`npm run hintergruende`), es steckt keine fremde Grafik darin.

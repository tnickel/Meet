import { BackgroundProcessor } from '@livekit/track-processors';

// Hintergrund-Erkennung von LiveKit für das eigene Kamerabild: Weichzeichner oder
// ein Hintergrundbild. Dieses Modul wird als eigenes Bündel gebaut
// (public/js/hintergrund.bundle.js) und erst geladen, wenn jemand einen Hintergrund
// wählt, weil das Erkennungsmodell mit rund 10 MB groß ist.

// Erkennungsmodell und WebAssembly liegen auf dem eigenen Server statt bei einem CDN.
// Die Dateien kopiert scripts/build-client.js nach public/hintergrund.
const assetPaths = {
    tasksVisionFileSet: '/hintergrund/wasm',
    modelAssetPath: '/hintergrund/selfie_segmenter.tflite',
};

// options: { mode: 'background-blur', blurRadius } oder
//          { mode: 'virtual-background', imagePath }
export function createBackgroundProcessor(options) {
    return BackgroundProcessor({ ...options, assetPaths });
}

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { rootDir } from '../server/config.js';

// Bündelt den Frontend-Quelltext aus src/client nach public/js.
const shared = {
    absWorkingDir: rootDir,
    bundle: true,
    minify: true,
    sourcemap: true,
    outdir: 'public/js',
    outExtension: { '.js': '.bundle.js' },
    logLevel: 'info',
};

await build({
    ...shared,
    entryPoints: { app: 'src/client/app.js', admin: 'src/client/admin.js' },
    format: 'iife',
    target: ['es2020'],
});

// Die Hintergrund-Erkennung ist ein eigenes Modul, das die Seite erst bei Bedarf lädt.
// Als ES-Modul, damit es per import() nachgeladen werden kann. splitting: Jede fertige Lösung
// wird ein eigenes Stück, das der Browser nur lädt, wenn sie jemand wählt. Die Stücke tragen
// eine Prüfsumme im Namen; alte Stücke räumt der Bau vorher weg
const jsOrdner = path.join(rootDir, 'public', 'js');
for (const name of fs.existsSync(jsOrdner) ? fs.readdirSync(jsOrdner) : []) {
    if (/^hintergrund-.*\.bundle\.js(\.map)?$/.test(name)) fs.rmSync(path.join(jsOrdner, name));
}
await build({
    ...shared,
    entryPoints: { hintergrund: 'src/client/hintergrund/index.js' },
    format: 'esm',
    target: ['es2020'],
    splitting: true,
    chunkNames: 'hintergrund-[hash]',
});

// Die WebAssembly-Dateien der Hintergrund-Erkennung liegen in den Paketen
// @mediapipe/tasks-vision und onnxruntime-web. Kopiert nach public/hintergrund, damit der
// Browser sie vom eigenen Server lädt.
// (Die package.json der Pakete ist nicht per exports freigegeben, deshalb der Weg über die
// Einstiegsdatei.)
const require = createRequire(import.meta.url);
const paketOrdner = (name) => {
    let ordner = path.dirname(fs.realpathSync(require.resolve(name)));
    while (!fs.existsSync(path.join(ordner, 'package.json'))) {
        const parent = path.dirname(ordner);
        if (parent === ordner) throw new Error(`Paketordner von ${name} nicht gefunden.`);
        ordner = parent;
    }
    return ordner;
};
const kopieren = (quellOrdner, namen, zielOrdner) => {
    const target = path.join(rootDir, 'public', 'hintergrund', ...zielOrdner);
    fs.mkdirSync(target, { recursive: true });
    for (const name of namen) fs.copyFileSync(path.join(quellOrdner, name), path.join(target, name));
    return target;
};

const vision = path.join(paketOrdner('@mediapipe/tasks-vision'), 'wasm');
kopieren(vision, fs.readdirSync(vision), ['wasm']);
console.log('  public\\hintergrund\\wasm        WebAssembly der Hintergrund-Erkennung kopiert');

// ONNX Runtime Web (nur der Teil für WebGPU, in der im Quelltext gewählten Fassung 1.22.0):
// lädt die Seite nur, wenn die Grafikkarte stark genug für MODNet ist
const ortPaket = paketOrdner('onnxruntime-web');
kopieren(path.join(ortPaket, 'dist'), ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'], ['ort']);
console.log(`  public\\hintergrund\\ort         ONNX Runtime Web ${JSON.parse(fs.readFileSync(path.join(ortPaket, 'package.json'), 'utf8')).version} (WebGPU) kopiert`);

// Die fertigen Lösungen: LiteMatte (Modell und die Rechenbibliothek TensorFlow.js) und Twilio
// (Modell und TensorFlow Lite) bringen ihre Dateien in ihren Paketen mit
const liteMatte = path.join(paketOrdner('litematte'), 'model');
for (const teil of fs.readdirSync(liteMatte)) kopieren(path.join(liteMatte, teil), fs.readdirSync(path.join(liteMatte, teil)), ['litematte', 'modell', teil]);
const tfjs = path.join(paketOrdner('@tensorflow/tfjs-backend-wasm'), 'dist');
kopieren(tfjs, fs.readdirSync(tfjs).filter((name) => name.endsWith('.wasm')), ['litematte', 'wasm']);
const twilio = path.join(paketOrdner('@twilio/video-processors'), 'dist', 'build');
kopieren(twilio, fs.readdirSync(twilio).filter((name) => /^(tflite|selfie)/.test(name)), ['twilio']);
console.log('  public\\hintergrund\\litematte   LiteMatte kopiert');
console.log('  public\\hintergrund\\twilio      Filter von Twilio kopiert');

// Die Modelle für MODNet und Robust Video Matting gehören ins Repository; fehlt eines, scheitert
// der Bau hier und nicht erst beim Nutzer
for (const name of ['modnet_fp32.onnx', 'rvm_mobilenetv3_fp32.onnx']) {
    if (!fs.existsSync(path.join(rootDir, 'public', 'hintergrund', name))) throw new Error(`public/hintergrund/${name} fehlt (siehe public/hintergrund/QUELLEN.md).`);
}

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
// Als ES-Modul, damit es per import() nachgeladen werden kann.
await build({
    ...shared,
    entryPoints: { hintergrund: 'src/client/hintergrund/index.js' },
    format: 'esm',
    target: ['es2020'],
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

// Das Modell für MODNet gehört ins Repository (public/hintergrund/modnet_fp32.onnx); fehlt es,
// scheitert der Bau hier und nicht erst beim Nutzer
const modell = path.join(rootDir, 'public', 'hintergrund', 'modnet_fp32.onnx');
if (!fs.existsSync(modell)) throw new Error('public/hintergrund/modnet_fp32.onnx fehlt (siehe public/hintergrund/QUELLEN.md).');

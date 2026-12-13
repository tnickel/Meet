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
    entryPoints: { hintergrund: 'src/client/hintergrund.js' },
    format: 'esm',
    target: ['es2020'],
});

// Die WebAssembly-Dateien der Hintergrund-Erkennung liegen im Paket
// @mediapipe/tasks-vision. Kopiert nach public/hintergrund/wasm, damit der Browser
// sie vom eigenen Server lädt.
// (Die package.json des Pakets ist nicht per exports freigegeben, deshalb der Weg
// über die Einstiegsdatei.)
const require = createRequire(import.meta.url);
let visionPackage = path.dirname(fs.realpathSync(require.resolve('@mediapipe/tasks-vision')));
while (!fs.existsSync(path.join(visionPackage, 'wasm'))) {
    const parent = path.dirname(visionPackage);
    if (parent === visionPackage) throw new Error('Ordner wasm von @mediapipe/tasks-vision nicht gefunden.');
    visionPackage = parent;
}
const source = path.join(visionPackage, 'wasm');
const target = path.join(rootDir, 'public', 'hintergrund', 'wasm');
fs.mkdirSync(target, { recursive: true });
for (const name of fs.readdirSync(source)) {
    fs.copyFileSync(path.join(source, name), path.join(target, name));
}
console.log('  public\\hintergrund\\wasm        WebAssembly der Hintergrund-Erkennung kopiert');

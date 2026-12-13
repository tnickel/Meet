import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { rootDir } from '../server/config.js';

// Lädt das offizielle LiveKit-Programm für das lokale Testen herunter (falls noch
// nicht geschehen), prüft es gegen die Prüfsumme des Releases und startet es mit
// livekit/dev.yaml. Aufruf: npm run livekit

const VERSION = '1.14.0';
const RELEASE_URL = `https://github.com/livekit/livekit/releases/download/v${VERSION}`;
const toolsDir = path.join(rootDir, '.tools');
const targetDir = path.join(toolsDir, `livekit-${VERSION}`);

const ASSETS = {
    'win32-x64': 'windows_amd64.zip',
    'win32-arm64': 'windows_arm64.zip',
    'linux-x64': 'linux_amd64.tar.gz',
    'linux-arm64': 'linux_arm64.tar.gz',
    'linux-arm': 'linux_armv7.tar.gz',
};

export const livekitBinary = path.join(
    targetDir,
    process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server',
);
export const devConfig = path.join(rootDir, 'livekit', 'dev.yaml');

async function download(url, target) {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`Download fehlgeschlagen: ${url} (HTTP ${response.status})`);
    await pipeline(response.body, fs.createWriteStream(target));
}

const sha256 = (file) =>
    new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        fs.createReadStream(file)
            .on('data', (chunk) => hash.update(chunk))
            .on('end', () => resolve(hash.digest('hex')))
            .on('error', reject);
    });

// Stellt das Programm bereit und liefert den Pfad. Eine vorhandene Datei wird
// nicht noch einmal geladen.
export async function ensureBinary() {
    if (fs.existsSync(livekitBinary)) return livekitBinary;

    const asset = ASSETS[`${process.platform}-${process.arch}`];
    if (!asset) {
        throw new Error(`Kein LiveKit-Download für ${process.platform}-${process.arch}. Siehe README.md.`);
    }
    const archiveName = `livekit_${VERSION}_${asset}`;

    fs.mkdirSync(targetDir, { recursive: true });
    // Bloßer Dateiname statt Pfad: tar würde "D:\…" als Servername lesen
    const archive = path.join(targetDir, archiveName);

    const checksums = await (await fetch(`${RELEASE_URL}/checksums.txt`)).text();
    const expected = checksums
        .split('\n')
        .find((line) => line.endsWith(archiveName))
        ?.split(/\s+/)[0];

    // Ein bereits vollständig geladenes Archiv wird wiederverwendet
    if (!fs.existsSync(archive) || (await sha256(archive)) !== expected) {
        console.log(`Lade LiveKit ${VERSION} herunter (${archiveName}) …`);
        await download(`${RELEASE_URL}/${archiveName}`, archive);
    }

    console.log('Prüfe Prüfsumme gegen den offiziellen Release …');
    const actual = await sha256(archive);
    if (!expected || expected !== actual) {
        fs.rmSync(archive, { force: true });
        throw new Error(`Prüfsumme stimmt nicht (erwartet ${expected}, gefunden ${actual}).`);
    }

    console.log('Entpacke …');
    // Unter Windows fest das mitgelieferte tar (bsdtar) verwenden, das auch .zip
    // entpackt. Über den bloßen Namen fände Git Bash stattdessen das GNU-tar von Git.
    const tar = process.platform === 'win32'
        ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar';
    const result = spawnSync(tar, [process.platform === 'win32' ? '-xf' : '-xzf', archiveName], {
        cwd: targetDir,
        stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Entpacken fehlgeschlagen (tar: Status ${result.status}).`);
    fs.rmSync(archive);
    return livekitBinary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const binary = await ensureBinary();
    console.log('LiveKit-Testserver läuft (Beenden mit Strg+C).\n');
    spawn(binary, ['--config', devConfig], { stdio: 'inherit', cwd: rootDir }).on('exit', (code) => process.exit(code ?? 0));
}

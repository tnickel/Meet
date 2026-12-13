import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { rootDir } from '../server/config.js';
import { VERSION } from '../server/version.js';
import { tempDir } from './helpers.js';

// Startet das richtige Startskript als eigenen Prozess, so wie `npm start` es tut.
// Die .env des Projekts wird dabei nicht gelesen (NODE_ENV=test).

const entry = path.join(rootDir, 'server', 'index.js');
const children = [];

after(() => {
    for (const child of children) child.kill();
});

const freePort = () =>
    new Promise((resolve) => {
        const probe = net.createServer();
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start({ port, dataDir, overrides = {}, importCode = '' }) {
    const env = {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        HOST: '127.0.0.1',
        BASE_URL: `http://127.0.0.1:${port}`,
        TRUST_PROXY: 'false',
        DATA_DIR: dataDir,
        // Ein Platzhalter-Hash, mit dem sich niemand anmeldet, aber im derzeitigen Aufwand
        ADMIN_PASSWORD_HASH: 'scrypt$131072$8$1$00$00',
        SESSION_SECRET: 's'.repeat(48),
        LIVEKIT_URL: 'http://127.0.0.1:1',
        LIVEKIT_PUBLIC_URL: 'ws://127.0.0.1:1',
        LIVEKIT_API_KEY: 'devkey',
        LIVEKIT_API_SECRET: 'geheim-geheim-geheim-geheim',
        ...overrides,
    };
    const args = importCode ? [`--import`, `data:text/javascript,${importCode}`, entry] : [entry];
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);

    const state = { out: '', err: '', code: null };
    child.stdout.on('data', (chunk) => (state.out += chunk));
    child.stderr.on('data', (chunk) => (state.err += chunk));
    state.exited = new Promise((resolve) => child.on('exit', (code) => resolve((state.code = code))));
    return { child, state };
}

// Wartet, bis die Bedingung auf die gesammelte Ausgabe zutrifft
async function until(state, predicate, { timeout = 20_000 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (predicate(state)) return;
        if (state.code !== null) break;
        await sleep(50);
    }
    assert.fail(`Bedingung nicht erfüllt. Ausgabe bisher:\n${state.out}\n${state.err}`);
}

describe('Startskript (server/index.js)', () => {
    it('startet, meldet die Adresse mit Zeitstempel und antwortet auf die Zustandsprüfung', async () => {
        const port = await freePort();
        const { child, state } = start({ port, dataDir: tempDir('meet-start-') });

        await until(state, (s) => s.out.includes('läuft auf'));
        // Die Startzeile nennt die Version. Im Quelltext ist kein Stand eingesetzt (den schreibt
        // erst das Schnüren mit git archive), darum folgt der Nummer kein „(Stand …)"
        assert.match(
            state.out,
            new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}(?:Z|[+-]\\d{2}:\\d{2}) INFO    Meet ${VERSION.replace(/\\./g, '\\.')} läuft auf http://127\\.0\\.0\\.1:\\d+ \\(Port \\d+\\)\\n$`),
        );

        const health = await fetch(`http://127.0.0.1:${port}/api/health`);
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { ok: true, version: VERSION, build: '' });

        child.kill('SIGTERM');
        await state.exited;
        // Windows kann kein SIGTERM zustellen: der Prozess endet dort ohne die Ausgabe
        if (process.platform !== 'win32') assert.equal(state.code, 0);
        assert.equal(state.err, '');
    });

    it('weist im Protokoll auf ein Passwort-Hash mit älterem Aufwand hin und startet trotzdem', async () => {
        const port = await freePort();
        const { child, state } = start({ port, dataDir: tempDir('meet-start-'), overrides: { ADMIN_PASSWORD_HASH: 'scrypt$16384$8$1$00$00' } });

        await until(state, (s) => s.out.includes('läuft auf'));
        assert.match(state.err, /WARNUNG ADMIN_PASSWORD_HASH ist mit dem Aufwand N=16384 gerechnet, üblich ist N=131072\./);
        assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200);

        child.kill('SIGTERM');
        await state.exited;
    });

    it('beendet mit klarer Meldung, wenn der Port schon belegt ist', async () => {
        const blocker = net.createServer();
        await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
        const { port } = blocker.address();
        try {
            const { state } = start({ port, dataDir: tempDir('meet-start-') });
            await state.exited;
            assert.equal(state.code, 1);
            assert.match(state.err, /FEHLER  Port \d+ ist bereits belegt\. Läuft Meet schon\?\n$/);
        } finally {
            await new Promise((resolve) => blocker.close(resolve));
        }
    });

    it('startet nicht mit unvollständigen Einstellungen und legt dabei keine Daten an', async () => {
        const port = await freePort();
        const dataDir = tempDir('meet-start-') + '-neu';
        const { state } = start({ port, dataDir, overrides: { SESSION_SECRET: 'zu kurz' } });
        await state.exited;
        assert.equal(state.code, 1);
        assert.match(state.err, /Meet kann nicht starten:\n  - SESSION_SECRET/);
        assert.equal(fs.existsSync(dataDir), false);
    });

    it('startet nicht mit einem verstümmelten Passwort-Hash und sagt, woran es liegt', async () => {
        const port = await freePort();
        const dataDir = tempDir('meet-start-') + '-hash';
        // So sieht der Hash aus, nachdem Docker Compose alles nach einem $ ersetzt hat
        const { state } = start({ port, dataDir, overrides: { ADMIN_PASSWORD_HASH: 'scrypt13107281' } });
        await state.exited;
        assert.equal(state.code, 1);
        assert.match(state.err, /Meet kann nicht starten:\n {2}- ADMIN_PASSWORD_HASH hat nicht die Form .*einfache Anführungszeichen/);
        assert.equal(fs.existsSync(dataDir), false);
    });

    it('schreibt einen Absturz mit Aufrufverlauf ins Protokoll und endet', async () => {
        const port = await freePort();
        const { state } = start({
            port,
            dataDir: tempDir('meet-start-'),
            importCode: 'setTimeout(() => { throw new TypeError("Test-Absturz"); }, 1200)',
        });
        await state.exited;
        assert.equal(state.code, 1);
        assert.match(state.err, /FEHLER  Absturz: nicht abgefangener Fehler, Meet wird beendet TypeError: Test-Absturz\n {4}at /);
    });

    it('protokolliert eine vergessene Ablehnung und läuft weiter', async () => {
        const port = await freePort();
        const { child, state } = start({
            port,
            dataDir: tempDir('meet-start-'),
            importCode: 'setTimeout(() => { Promise.reject(new Error("Test-Ablehnung")); }, 1200)',
        });
        await until(state, (s) => s.err.includes('Test-Ablehnung'));
        assert.match(state.err, /FEHLER  Nicht verarbeiteter Fehler in einer Hintergrund-Aufgabe: Error: Test-Ablehnung\n {4}at /);
        assert.equal(state.code, null);

        const health = await fetch(`http://127.0.0.1:${port}/api/health`);
        assert.equal(health.status, 200);
        child.kill();
    });
});

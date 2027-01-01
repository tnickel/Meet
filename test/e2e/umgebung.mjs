// Die Umgebung für die Bildschirm-Tests: ein eigener LiveKit-Testserver auf anderen
// Ports als beim Entwickeln und die Meet-Anwendung mit frischen, leeren Daten – alles
// nur für diesen Lauf. Die .env des Projekts, der eigene Entwicklungsstart unter
// Port 3005 und die Meeting-Daten dort bleiben unberührt.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RoomServiceClient } from 'livekit-server-sdk';
import { ensureBinary } from '../../scripts/livekit-local.js';
import { createApp } from '../../server/app.js';
import { hashPassword } from '../../server/auth.js';
import { limits } from '../../server/config.js';
import { createLogger } from '../../server/logger.js';
import { LiveKitService } from '../../server/livekit.js';
import { MeetingScheduler } from '../../server/scheduler.js';
import { MeetingStore } from '../../server/store.js';

// Fest vergeben, nur für die Tests. Der Admin-Zugang gilt allein in dieser Umgebung.
export const ADMIN_PASSWORD = 'e2e-passwort-geheim-123';
export const APP_PORT = 3015;
const LIVEKIT_PORT = 17880;
const LIVEKIT_KEY = 'e2ekey';
const LIVEKIT_SECRET = 'e2e-geheim-e2e-geheim-e2e-geheim';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const portFree = (port) =>
    new Promise((resolve) => {
        const socket = net.connect({ port, host: '127.0.0.1' });
        const done = (free) => {
            socket.destroy();
            resolve(free);
        };
        socket.once('connect', () => done(false));
        socket.once('error', () => done(true));
        socket.setTimeout(1500, () => done(true));
    });

// Die Ports der Testumgebung, alle außerhalb derer vom Entwickeln (3005, 7880 bis 7882)
const portsOf = (appPort) => [appPort, LIVEKIT_PORT, LIVEKIT_PORT + 1, LIVEKIT_PORT + 2];

// Liefert die belegten Ports der Testumgebung, leer wenn alle frei sind. Das ist die erste
// Prüfung jedes Laufs: Sind sie belegt, läuft schon ein anderer. Der darf nicht gestört
// werden (siehe run.mjs), denn die Chrome-Fenster zweier Läufe sehen gleich aus.
export const busyPorts = async (appPort = APP_PORT) => {
    const busy = [];
    for (const port of portsOf(appPort)) {
        if (!(await portFree(port))) busy.push(port);
    }
    return busy;
};

// appPort: Port der Anwendung (3015; für die Anleitungsbilder 3005, weil dort die
// Adresse im Bild zu sehen ist). now und newCode dienen nur den Anleitungsbildern:
// eine feste Uhr und eine feste Meeting-Zahl, damit die Bilder zum Text passen.
export async function startEnvironment({ appPort = APP_PORT, now, newCode } = {}) {
    const busy = await busyPorts(appPort);
    if (busy.length) throw new Error(`Port bereits belegt: ${busy.join(', ')}. Läuft noch ein alter Test?`);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-e2e-umgebung-'));
    const baseUrl = `http://localhost:${appPort}`;
    // Node wählt bei localhost teils IPv6 (::1); die Anwendung hört nur auf 127.0.0.1
    const processUrl = `http://127.0.0.1:${appPort}`;

    // ─── LiveKit-Testserver ────────────────────────────────
    const config = `# Nur für die Bildschirm-Tests angelegt
port: ${LIVEKIT_PORT}
bind_addresses:
  - 127.0.0.1
rtc:
  tcp_port: ${LIVEKIT_PORT + 1}
  udp_port: ${LIVEKIT_PORT + 2}
  use_external_ip: false
keys:
  ${LIVEKIT_KEY}: ${LIVEKIT_SECRET}
room:
  auto_create: false
logging:
  level: warn
`;
    const livekitConfig = path.join(dir, 'livekit.yaml');
    fs.writeFileSync(livekitConfig, config);
    const livekitLog = fs.openSync(path.join(dir, 'livekit.log'), 'a');
    let livekitProcess = null;
    // Endet der Test abrupt (etwa durch einen Absturz), darf der Testserver nicht stehen
    // bleiben. Im exit-Hook sind nur Aufrufe ohne Wartezeit erlaubt
    process.on('exit', () => livekitProcess?.kill());
    const startLiveKit = async () => {
        livekitProcess = spawn(await ensureBinary(), ['--config', livekitConfig], {
            stdio: ['ignore', livekitLog, livekitLog],
            windowsHide: true,
        });
        livekitProcess.once('error', (error) => console.error('LiveKit-Testserver:', error.message));
        const until = Date.now() + 20_000;
        while (Date.now() < until) {
            if (livekitProcess.exitCode !== null) {
                throw new Error(`LiveKit endete sofort mit Code ${livekitProcess.exitCode}. Siehe ${path.join(dir, 'livekit.log')}`);
            }
            if (await fetch(`http://127.0.0.1:${LIVEKIT_PORT}`).then((response) => response.ok, () => false)) return;
            await sleep(200);
        }
        throw new Error(`LiveKit antwortet nicht auf Port ${LIVEKIT_PORT}. Siehe ${path.join(dir, 'livekit.log')}`);
    };
    await startLiveKit();

    // ─── Meet-Anwendung, im selben Prozess wie die Tests ───
    const logFile = path.join(dir, 'server.log');
    const logStream = { write: (text) => fs.writeFileSync(logFile, text, { flag: 'a' }) };
    const log = createLogger({ stdout: logStream, stderr: logStream });
    const appConfig = {
        port: appPort,
        baseUrl,
        bind: '127.0.0.1',
        secureCookies: false,
        trustProxy: false,
        dataDir: dir,
        adminUser: 'admin',
        adminPasswordHash: await hashPassword(ADMIN_PASSWORD),
        sessionSecret: 'e2e-sitzungs-geheimnis-'.repeat(2),
        livekit: {
            url: `http://127.0.0.1:${LIVEKIT_PORT}`,
            publicUrl: `ws://localhost:${LIVEKIT_PORT}`,
            apiKey: LIVEKIT_KEY,
            apiSecret: LIVEKIT_SECRET,
        },
        maxParticipants: 5,
        limits,
        issues: [],
    };
    const store = new MeetingStore(path.join(dir, 'meetings.json')).load();
    // Die Prüfungen geben viele falsche Zahlen ein. Die Sperre danach prüft einstieg.mjs am Ende
    store.setSetting('codeLock', { enabled: false });
    const livekit = new LiveKitService({ ...appConfig.livekit, maxParticipants: 5, limits });
    const clock = now ?? (() => Date.now());
    const scheduler = new MeetingScheduler({ store, livekit, now: clock, log }).start();
    const server = http.createServer(createApp({ config: appConfig, store, livekit, log, now: clock, ...(newCode ? { newCode } : {}) }));
    const roomService = new RoomServiceClient(appConfig.livekit.url, LIVEKIT_KEY, LIVEKIT_SECRET);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(appPort, '127.0.0.1', resolve);
    });

    // ─── Hilfe für die Tests ───────────────────────────────
    let cookie = '';
    // Ruft die Schnittstelle der Anwendung auf, wie die Seiten es tun (ohne Anmeldung)
    const api = async (method, url, body, { keepCookie = true } = {}) => {
        const headers = {};
        if (keepCookie && cookie) headers.Cookie = cookie;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(`${processUrl}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await response.text();
        const isJson = (response.headers.get('content-type') || '').includes('application/json');
        return { ok: response.ok, status: response.status, headers: response.headers, text, body: isJson ? JSON.parse(text) : null };
    };
    const login = () => api('POST', '/api/admin/login', { username: 'admin', password: ADMIN_PASSWORD });

    // Legt ein Meeting über die Verwaltungsschnittstelle an. minutes: Dauer ab jetzt.
    // permanent: ohne Zeitraum, mit 8 Stellen
    const createMeeting = async ({ title = '', minutes = 60, startsIn = 0, startsAt, endsAt, permanent = false } = {}) => {
        const signedIn = await login();
        if (!signedIn.ok) throw new Error(`Anmeldung an der Test-Umgebung fehlgeschlagen (${signedIn.status}): ${signedIn.text}`);
        const from = startsAt ?? new Date(Date.now() + startsIn * 60_000).toISOString();
        const response = await api('POST', '/api/admin/meetings', {
            title,
            ...(permanent
                ? { permanent }
                : { startsAt: from, endsAt: endsAt ?? new Date(Date.parse(from) + minutes * 60_000).toISOString() }),
        });
        if (response.status !== 201) throw new Error(`Meeting konnte nicht angelegt werden: ${response.status} ${response.text}`);
        return response.body.meeting;
    };

    // Ein Meeting, das in wenigen Sekunden abläuft. Es begann vor 5 Minuten, dem
    // Mindestzeitraum, damit die Prüfung der Dauer besteht.
    const createShortMeeting = (seconds) => {
        const now = Date.now();
        return createMeeting({
            startsAt: new Date(now - 5 * 60_000).toISOString(),
            endsAt: new Date(now + seconds * 1000).toISOString(),
        });
    };

    // Wer gerade wirklich im Raum ist, laut LiveKit-Server
    const participants = async (code) => {
        try {
            return await roomService.listParticipants(code);
        } catch {
            return [];
        }
    };

    // Entfernt eine Person aus dem Raum, wie es nur der Server kann (etwa ein
    // Verwalter mit Zusatzwerkzeug): ihre Verbindung wird von einer Seite getrennt
    const removeParticipant = async (code, name) => {
        const person = (await roomService.listParticipants(code)).find((candidate) => candidate.name === name);
        if (!person) throw new Error(`${name} ist nicht im Raum ${code}`);
        await roomService.removeParticipant(code, person.identity);
    };

    // Lässt den Meeting-Server ausfallen (etwa Neustart) und wieder hochkommen
    const stopLiveKit = async () => {
        const exiting = new Promise((resolve) => livekitProcess.once('exit', resolve));
        livekitProcess.kill();
        await exiting;
    };
    const restartLiveKit = () => startLiveKit();

    // Legt die Testumgebung still und räumt die Daten weg. keepDir hält die Ordner
    // mit den Protokollen für die Fehlersuche.
    const stop = async ({ keepDir = false } = {}) => {
        await scheduler.stop();
        await new Promise((resolve) => server.close(resolve));
        livekitProcess?.kill();
        await sleep(300);
        fs.closeSync(livekitLog);
        if (!keepDir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    };

    // Die meisten Prüfungen laufen mit höchstens 5 Personen je Meeting, damit ein volles
    // Meeting nicht 20 Browser braucht. Gilt für Meetings, die danach betreten werden
    const setMaxParticipants = (max) => {
        appConfig.maxParticipants = max;
        livekit.maxParticipants = max;
    };

    return {
        setMaxParticipants,
        // Für den Browser
        baseUrl,
        // Für Aufrufe aus Node: localhost wählt dort teils IPv6, die Anwendung hört nur
        // auf 127.0.0.1
        internalUrl: processUrl,
        dir,
        store,
        createMeeting,
        createShortMeeting,
        participants,
        removeParticipant,
        stopLiveKit,
        restartLiveKit,
        api,
        login,
        logText: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''),
        stop,
    };
}

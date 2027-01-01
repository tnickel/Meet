import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { limits } from '../server/config.js';
import { hashPassword } from '../server/auth.js';
import { createApp } from '../server/app.js';
import { MeetingStore } from '../server/store.js';

export const silentLog = {
    info() {},
    warn() {},
    error() {},
};

export const ADMIN_PASSWORD = 'richtiges-passwort-123';
// Ein Protokoll, das die Zeilen für Prüfungen sammelt
export function captureLog() {
    const lines = [];
    const add = (level) => (...args) => lines.push({ level, text: args.map(String).join(' ') });
    return { log: { info: add('info'), warn: add('warn'), error: add('error') }, lines };
}

export const testSecret = 's'.repeat(48);
// Einmal rechnen statt bei jedem Test-Server. Mit dem vollen Aufwand (128 MiB, etwa
// 300 ms je Hash) bräuchten die Tests eine halbe Minute länger; die Regeln der Anmeldung
// hängen nicht vom Aufwand ab. Der volle Aufwand ist in auth.test.js geprüft.
const adminHash = await hashPassword(ADMIN_PASSWORD, { N: 1024, maxmem: 64 * 1024 * 1024 });

// Legt einen Ordner unter %TEMP% an, der beim Ende des Testlaufs wieder gelöscht wird
const tempDirs = [];
export function tempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}
process.on('exit', () => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// Statt LiveKit: merkt sich Räume, Teilnehmer und ausgestellte Tokens im Speicher
export class FakeLiveKit {
    constructor() {
        this.rooms = new Map();
        // Ende des Meetings je Raum (room.metadata, siehe server/livekit.js)
        this.metadata = new Map();
        this.tokens = [];
        this.deleted = [];
        this.chats = [];
        this.failNext = false;
        this.publicUrl = 'ws://localhost:7880';
    }

    maybeFail() {
        if (!this.failNext) return;
        this.failNext = false;
        throw new Error('connect ECONNREFUSED 127.0.0.1:7880');
    }

    async ensureRoom(code, endsAt) {
        this.maybeFail();
        if (!this.rooms.has(code)) this.rooms.set(code, new Set());
        if (endsAt) this.metadata.set(code, endsAt);
    }

    // Bringt einem offenen Raum das neue Ende bei. Einen Raum, den es nicht gibt, erreicht
    // es nicht (er bekommt es bei ensureRoom), wie in der echten Klasse
    async setEndsAt(code, endsAt) {
        this.maybeFail();
        if (this.rooms.has(code)) this.metadata.set(code, endsAt);
    }

    // Chatnachrichten, die der Server in den Raum gibt
    async sendChat(code, message) {
        this.maybeFail();
        this.chats.push({ code, ...message });
    }

    async sendChatRemoval(code, id) {
        this.maybeFail();
        this.chats.push({ code, remove: id });
    }

    async countParticipants(code) {
        this.maybeFail();
        return this.rooms.get(code)?.size || 0;
    }

    async deleteRoom(code) {
        this.maybeFail();
        this.rooms.delete(code);
        this.metadata.delete(code);
        this.deleted.push(code);
    }

    async joinToken({ room, identity, ttlSeconds }) {
        this.tokens.push({ room, identity, ttlSeconds });
        return `token-${this.tokens.length}`;
    }

    join(code, identity) {
        if (!this.rooms.has(code)) this.rooms.set(code, new Set());
        this.rooms.get(code).add(identity);
    }
}

export function testConfig(overrides = {}) {
    return {
        port: 0,
        baseUrl: 'http://meet.test',
        bind: '127.0.0.1',
        secureCookies: false,
        trustProxy: false,
        dataDir: os.tmpdir(),
        adminUser: 'admin',
        adminPasswordHash: adminHash,
        sessionSecret: testSecret,
        livekit: {
            url: 'http://127.0.0.1:7880',
            publicUrl: 'ws://localhost:7880',
            apiKey: 'testkey',
            apiSecret: 'testsecret-testsecret-testsecret-testsecret',
        },
        maxParticipants: 5,
        limits,
        ...overrides,
    };
}

// Leerer Meeting-Speicher in einem frischen Ordner
export function newStore() {
    return new MeetingStore(path.join(tempDir('meet-test-'), 'meetings.json')).load();
}

export const BASE_TIME = Date.parse('2026-12-13T14:00:00Z');
// Zeitangabe in Minuten relativ zur Test-Uhrzeit 14:00 UTC
export const minutesFromNow = (minutes) => new Date(BASE_TIME + minutes * 60_000).toISOString();

export function meetingData(code, startsAt, endsAt, extra = {}) {
    return {
        code,
        title: '',
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        createdAt: new Date(startsAt).toISOString(),
        ...extra,
    };
}

// Startet die App auf einem freien Port. Die Zeit steht in clock.now und lässt sich
// von Test zu Test verschieben.
// Der Webhook der Sirene ruft in Tests nie hinaus: Die Aufrufe landen in webhook.calls
export function fakeWebhook(status = 200) {
    const webhook = async (url) => {
        webhook.calls.push(url);
        return { ok: status >= 200 && status < 300, status };
    };
    webhook.calls = [];
    return webhook;
}

export async function startTestServer({
    config = testConfig(),
    livekit = new FakeLiveKit(),
    store = newStore(),
    log = silentLog,
    webhook = fakeWebhook(),
} = {}) {
    const clock = { now: BASE_TIME };
    const app = createApp({ config, store, livekit, now: () => clock.now, log, webhook, sirenPauseMs: 0 });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    let cookie = '';
    const call = async (method, url, { body, headers = {}, keepCookie = true } = {}) => {
        const send = { ...headers };
        if (keepCookie && cookie) send.Cookie = cookie;
        if (body !== undefined) send['Content-Type'] = 'application/json';
        const response = await fetch(origin + url, {
            method,
            headers: send,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await response.text();
        const isJson = (response.headers.get('content-type') || '').includes('application/json');
        return { status: response.status, headers: response.headers, text, body: isJson ? JSON.parse(text) : null };
    };

    const login = () => call('POST', '/api/admin/login', { body: { username: 'admin', password: ADMIN_PASSWORD } });
    const close = () => new Promise((resolve) => server.close(resolve));

    return { call, login, close, clock, store, livekit, webhook, origin, config, get cookie() { return cookie; } };
}

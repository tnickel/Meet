import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../server/app.js';
import { MeetingStore } from '../server/store.js';
import { ADMIN_PASSWORD, BASE_TIME, FakeLiveKit, captureLog, fakeWebhook, meetingData, minutesFromNow, newStore, startTestServer, testConfig } from './helpers.js';

const servers = [];
async function start(options) {
    const running = await startTestServer(options);
    servers.push(running);
    return running;
}
afterEach(async () => {
    await Promise.all(servers.splice(0).map((running) => running.close()));
});

// Tag und Uhrzeit, wie das Protokoll sie schreibt: in der Zeit des Rechners, der gerade läuft
const dayOf = (iso) => new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' }).format(new Date(iso));
const clockOf = (iso) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

const createBody = (minutes = 60) => ({
    title: 'Kundentermin',
    startsAt: minutesFromNow(0),
    endsAt: minutesFromNow(minutes),
});

// Ein Test-Server mit angemeldeter Verwaltung
async function signedIn(options) {
    const running = await start(options);
    await running.login();
    return running;
}

// Ohne die Sperre nach falschen Zahlen, für die Prüfung der übrigen Grenzen
function storeWithoutLock() {
    const store = newStore();
    store.setSetting('codeLock', { enabled: false });
    return store;
}

describe('Sicherheitskopfzeilen', () => {
    it('setzt die Schutzmechanismen für alle Antworten', async () => {
        const { call } = await start();
        const response = await call('GET', '/api/health');

        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
        // Neben der Leitung (ws://) auch dieselbe Adresse über http://: die fragt die
        // LiveKit-Bibliothek beim Wiederverbinden zuerst ab (/rtc/v1/validate)
        assert.match(response.headers.get('content-security-policy'), /connect-src 'self' ws:\/\/localhost:7880 http:\/\/localhost:7880(;|$)/);
        // Erlaubt ist ausschließlich WebAssembly (für die Hintergrund-Erkennung), weder
        // eingebetteter Skripttext noch eval
        assert.match(response.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval'/);
        assert.doesNotMatch(response.headers.get('content-security-policy'), /'(unsafe-inline|unsafe-eval)'/);
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(response.headers.get('x-frame-options'), 'DENY');
        assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('x-powered-by'), null);
    });

    it('erlaubt für LiveKit auch die gleiche Adresse über https, wie auf dem Server', async () => {
        const { call } = await start({ config: testConfig({ livekit: { ...testConfig().livekit, publicUrl: 'wss://meet.example' } }) });
        assert.match((await call('GET', '/api/health')).headers.get('content-security-policy'), /connect-src 'self' wss:\/\/meet\.example https:\/\/meet\.example(;|$)/);
    });

    it('sendet HSTS nur bei HTTPS', async () => {
        const { call } = await start({ config: testConfig({ secureCookies: true, baseUrl: 'https://meet.example' }) });
        assert.equal((await call('GET', '/api/health')).headers.get('strict-transport-security'), 'max-age=31536000');
    });
});

describe('Beitreten (/api/join)', () => {
    const join = (running, body, headers) => running.call('POST', '/api/join', { body, headers, keepCookie: false });
    const active = (running, extra) =>
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30), { title: 'Geheim', ...extra }));

    it('liefert Token und Serveradresse für ein laufendes Meeting', async () => {
        const running = await start();
        active(running);
        const response = await join(running, { code: ' 123456 ', name: ' Anna  Schmidt ' });

        assert.equal(response.status, 200);
        assert.equal(response.body.url, 'ws://localhost:7880');
        assert.equal(response.body.token, 'token-1');
        assert.deepEqual(response.body.meeting, {
            code: '123456',
            endsAt: minutesFromNow(30),
            maxParticipants: 5,
        });
        // Der Titel ist intern und den Gästen nicht zu zeigen
        assert.equal(JSON.stringify(response.body).includes('Geheim'), false);
        assert.equal(running.livekit.rooms.has('123456'), true);
    });

    it('lehnt unbekannte und ungültige Angaben ab', async () => {
        const running = await start();
        active(running);
        assert.equal((await join(running, { code: '654321', name: 'Anna' })).status, 404);
        assert.equal((await join(running, { code: '12345', name: 'Anna' })).status, 400);
        assert.equal((await join(running, { code: 'abcdef', name: 'Anna' })).status, 400);
        assert.equal((await join(running, { code: '123456', name: '   ' })).status, 400);
        assert.equal((await join(running, { code: '123456' })).status, 400);
        assert.equal(running.livekit.tokens.length, 0);
    });

    it('lehnt vor Beginn ab und nennt den Anfang', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(15), minutesFromNow(45)));
        const response = await join(running, { code: '123456', name: 'Anna' });
        assert.equal(response.status, 409);
        assert.equal(response.body.startsAt, minutesFromNow(15));
        assert.equal(running.livekit.tokens.length, 0);
    });

    it('hält fest, wer vor dem Anfang klopfte: für die Verwaltung, und im Protokoll mit Name und geplantem Anfang', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log });
        running.store.add(meetingData('123456', minutesFromNow(15), minutesFromNow(45)));

        running.clock.now = BASE_TIME + 60_000;
        assert.equal((await join(running, { code: '123456', name: ' Anna  Schmidt ' })).status, 409);
        running.clock.now = BASE_TIME + 2 * 60_000;
        await join(running, { code: '123456', name: 'Ben' });
        running.clock.now = BASE_TIME + 3 * 60_000;
        await join(running, { code: '123456', name: 'Anna Schmidt' });

        // Je Zeile: Grund, Zahl, geplanter Anfang, wer es wann versuchte, Adresse
        const early = lines.filter((line) => line.text.includes('noch nicht begonnen'));
        assert.deepEqual(early.map((line) => line.level), ['warn', 'warn', 'warn']);
        const plan = `Beitritt abgelehnt: Das Meeting hat noch nicht begonnen (123456, geplant ${dayOf(minutesFromNow(15))} um ${clockOf(minutesFromNow(15))} Uhr, `;
        assert.deepEqual(
            early.map((line) => line.text),
            [
                `${plan}Anna Schmidt versuchte es um ${clockOf(minutesFromNow(1))} Uhr, 127.0.0.1)`,
                `${plan}Ben versuchte es um ${clockOf(minutesFromNow(2))} Uhr, 127.0.0.1)`,
                `${plan}Anna Schmidt versuchte es um ${clockOf(minutesFromNow(3))} Uhr, 127.0.0.1)`,
            ],
        );

        // Für die Verwaltung: je Name erster und letzter Versuch und die Zahl der Versuche
        const stored = running.store.get('123456');
        assert.deepEqual(stored.early, [
            { name: 'Anna Schmidt', firstAt: minutesFromNow(1), lastAt: minutesFromNow(3), attempts: 2 },
            { name: 'Ben', firstAt: minutesFromNow(2), lastAt: minutesFromNow(2), attempts: 1 },
        ]);
        assert.equal(stored.earlyTotal, 3);
        // Es steht in der Datei, nicht nur im Speicher
        assert.deepEqual(new MeetingStore(running.store.filePath).load().get('123456').early, stored.early);
        // Und die Liste der Verwaltung führt es
        await running.login();
        const listed = (await running.call('GET', '/api/admin/meetings')).body.meetings.find((meeting) => meeting.code === '123456');
        assert.deepEqual(listed.early, stored.early);
        assert.equal(listed.earlyTotal, 3);
    });

    it('lehnt vor Beginn auch ab, wenn sich der Versuch nicht festhalten lässt', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log });
        running.store.add(meetingData('123456', minutesFromNow(15), minutesFromNow(45)));
        running.store.update = () => {
            throw new Error('Platte voll');
        };

        const response = await join(running, { code: '123456', name: 'Anna' });
        assert.equal(response.status, 409);
        assert.equal(lines.filter((line) => line.level === 'warn' && line.text.includes('noch nicht begonnen')).length, 1);
        assert.equal(lines.filter((line) => line.level === 'error' && /vor dem Anfang/.test(line.text)).length, 1);
    });

    it('lehnt nach dem Zeitraum ab', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(-45), minutesFromNow(-1)));
        const response = await join(running, { code: '123456', name: 'Anna' });
        assert.equal(response.status, 410);
        assert.equal(running.livekit.tokens.length, 0);
    });

    it('lehnt ein vom Admin beendetes Meeting ab', async () => {
        const running = await start();
        active(running, { endedAt: minutesFromNow(-2) });
        assert.equal((await join(running, { code: '123456', name: 'Anna' })).status, 410);
    });

    it('begrenzt die Gültigkeit des Tokens auf den Zeitraum', async () => {
        const running = await start();
        running.store.add(meetingData('111111', minutesFromNow(0), minutesFromNow(120)));
        running.store.add(meetingData('222222', minutesFromNow(0), minutesFromNow(5)));
        running.store.add(meetingData('333333', minutesFromNow(0), minutesFromNow(0.5)));
        await join(running, { code: '111111', name: 'Anna' });
        await join(running, { code: '222222', name: 'Anna' });
        await join(running, { code: '333333', name: 'Anna' });
        assert.deepEqual(running.livekit.tokens.map((token) => token.ttlSeconds), [600, 300, 60]);
    });

    it('lehnt ab, wenn das Meeting voll ist', async () => {
        const running = await start();
        active(running);
        running.livekit.join('123456', 'a');
        running.livekit.join('123456', 'b');
        running.livekit.join('123456', 'c');
        running.livekit.join('123456', 'd');
        const last = await join(running, { code: '123456', name: 'Fünfter' });
        assert.equal(last.status, 200);
        // Der fünfte Teilnehmer ist jetzt tatsächlich im Raum
        running.livekit.join('123456', 'e');

        const sixth = await join(running, { code: '123456', name: 'Sechster' });
        assert.equal(sixth.status, 403);
        assert.match(sixth.body.error, /voll \(maximal 5 Personen\)/);
        assert.equal(running.livekit.tokens.length, 1);
    });

    it('meldet einen nicht erreichbaren LiveKit-Server', async () => {
        const running = await start();
        active(running);
        running.livekit.failNext = true;
        const response = await join(running, { code: '123456', name: 'Anna' });
        assert.equal(response.status, 503);
        assert.match(response.body.error, /nicht erreichbar/);
    });

    it('drosselt zu viele Versuche je Adresse', async () => {
        const running = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = (address) => join(running, { code: '654321', name: 'Anna' }, { 'X-Forwarded-For': address });

        for (let i = 0; i < 20; i += 1) assert.equal((await attempt('203.0.113.5')).status, 404);
        const blocked = await attempt('203.0.113.5');
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get('retry-after')) > 0);

        // Andere Adresse und direkter Zugriff sind nicht betroffen
        assert.equal((await attempt('203.0.113.6')).status, 404);
        assert.equal((await join(running, { code: '654321', name: 'Anna' })).status, 404);

        // Bei IPv6 zählt der Adressblock als eine Adresse
        for (let i = 0; i < 20; i += 1) assert.equal((await attempt('2001:db8::1')).status, 404);
        assert.equal((await attempt('2001:db8::2')).status, 429);
        assert.equal((await attempt('2001:db8:0:1::1')).status, 404);
    });
});

describe('Zustand des Meetings (/api/meetings/:code)', () => {
    const state = (running, code) => running.call('GET', `/api/meetings/${code}`, { keepCookie: false });

    it('sagt ohne Anmeldung, ob das Meeting offen, geplant oder beendet ist – mit Anfang und Ende, ohne Titel und ohne die Wartenden', async () => {
        const running = await start();
        const internal = { title: 'Geheim', early: [{ name: 'Warter', firstAt: minutesFromNow(-1), lastAt: minutesFromNow(-1), attempts: 1 }], earlyTotal: 1 };
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30), internal));
        running.store.add(meetingData('222222', minutesFromNow(10), minutesFromNow(40), internal));
        running.store.add(meetingData('333333', minutesFromNow(-40), minutesFromNow(-1), internal));

        const answers = [];
        for (const [code, status] of [
            ['123456', 'active'],
            ['222222', 'scheduled'],
            ['333333', 'ended'],
        ]) {
            const response = await state(running, code);
            assert.equal(response.status, 200, code);
            assert.equal(response.body.meeting.status, status);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            answers.push(response.text);
        }
        assert.deepEqual(JSON.parse(answers[0]).meeting, { code: '123456', status: 'active', startsAt: minutesFromNow(-10), endsAt: minutesFromNow(30) });
        assert.equal(answers.some((text) => text.includes('Geheim') || text.includes('Warter')), false);
    });

    it('kennt unbekannte und ungültige Zahlen nicht, auch nicht in anderer Schreibweise des Pfads', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        for (const code of ['654321', '12345', '1234567', 'abcdef', '%20']) {
            const response = await state(running, code);
            assert.equal(response.status, 404, code);
            assert.equal(response.body?.error, 'Kein Meeting mit dieser Zahl gefunden.', code);
        }
        for (const path of ['/API/meetings/123456', '/api/meetings/123456/', '/api/Meetings/123456']) {
            assert.equal((await running.call('GET', path, { keepCookie: false })).status, 404, path);
        }
    });

    it('bremst vieles Nachfragen je Adresse ab, ohne das Budget der Beitritte anzutasten', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        for (let attempt = 0; attempt < 30; attempt += 1) assert.equal((await state(running, '123456')).status, 200);

        const limited = await state(running, '123456');
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get('retry-after')) > 0);
        // Nach der Minute ist wieder frei
        running.clock.now += 61_000;
        assert.equal((await state(running, '123456')).status, 200);
        // Der Beitritt hat sein eigenes Budget
        assert.equal((await running.call('POST', '/api/join', { body: { code: '123456', name: 'Anna' }, keepCookie: false })).status, 200);
    });

    it('bremst nach 100 falschen Zahlen aus vielen Adressen alle aus, nur nicht, wer seine Zahl schon kennt', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log, config: testConfig({ trustProxy: true }) });
        running.store.add({ code: '12345678', permanent: true, title: '', startsAt: minutesFromNow(-10) });
        const from = (ip) => ({ headers: { 'X-Forwarded-For': ip }, keepCookie: false });
        const join = (ip, code) => running.call('POST', '/api/join', { ...from(ip), body: { code, name: 'Anna' } });
        const ask = (ip, code) => running.call('GET', `/api/meetings/${code}`, from(ip));

        assert.equal((await join('198.51.100.1', '12345678')).status, 200);
        // Dieselbe falsche Zahl immer wieder abgefragt zählt nur einmal
        for (let i = 0; i < 20; i += 1) assert.equal((await ask('198.51.100.2', '99999999')).status, 404);
        for (let i = 0; i < 98; i += 1) assert.equal((await join(`203.0.113.${i}`, String(20000000 + i))).status, 404);
        // Noch ist Platz für eine: Eine fremde Adresse kommt mit der richtigen Zahl hinein
        assert.equal((await ask('198.51.100.3', '12345678')).status, 200);
        assert.equal((await ask('198.51.100.4', '30000000')).status, 404);

        // Die Antwort ist für richtige und falsche Zahlen gleich
        const right = await join('192.0.2.1', '12345678');
        const wrong = await join('192.0.2.2', '30000001');
        assert.equal(right.status, 429);
        assert.equal(wrong.status, 429);
        assert.equal(right.text, wrong.text);
        assert.ok(Number(right.headers.get('retry-after')) > 0);
        assert.equal((await ask('192.0.2.1', '12345678')).status, 429);
        // Wer schon drin war, kommt zurück, aber nur mit dieser Zahl
        assert.equal((await join('198.51.100.1', '12345678')).status, 200);
        assert.equal((await join('198.51.100.1', '30000002')).status, 429);
        assert.equal(lines.filter((line) => line.text.startsWith('Meeting-Zahlen werden kurz nicht mehr geprüft')).length, 1);

        running.clock.now += 61_000;
        assert.equal((await join('192.0.2.1', '12345678')).status, 200);
    });

    // Die Abfrage verrät, ob es zu einer Zahl ein Meeting gibt – wie ein Beitrittsversuch.
    // Darum darf sie kein schnellerer Weg sein, Zahlen zu raten: Die Einstiegsseite fragt
    // ihre eine Zahl immer wieder, ein Rater fragt viele verschiedene
    it('lässt von einer Adresse in einer Minute nur sechs verschiedene Zahlen durch, dieselbe beliebig oft', async () => {
        const running = await start({ store: storeWithoutLock() });
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        // Wirre Pfade zählen nicht als Zahlen: Sie könnten nie etwas verraten
        for (const path of ['abc', '12345', '%20', '1234567']) assert.equal((await state(running, path)).status, 404, path);
        for (const code of ['123456', '222222', '333333', '444444', '555555', '666666']) {
            assert.equal((await state(running, code)).status, code === '123456' ? 200 : 404, code);
        }
        // Die erste bleibt abfragbar, sooft sie gefragt wird: Die Einstiegsseite tut das alle 15 Sekunden
        running.clock.now += 15_000;
        assert.equal((await state(running, '123456')).status, 200);
        // Die siebte verschiedene Zahl kommt nicht durch
        const seventh = await state(running, '777777');
        assert.equal(seventh.status, 429);
        assert.ok(Number(seventh.headers.get('retry-after')) > 0);
        // Eine Minute nach den anderen sechs ist ihr Platz frei
        running.clock.now += 46_000;
        assert.equal((await state(running, '777777')).status, 404);
        assert.equal((await state(running, '123456')).status, 200);
    });

    it('verrät bei zu vielen verschiedenen Zahlen nichts: ob es das Meeting gibt oder nicht, die Antwort ist dieselbe', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log, store: storeWithoutLock() });
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        running.store.add(meetingData('777777', minutesFromNow(-10), minutesFromNow(30)));
        for (const code of ['111111', '222222', '333333', '444444', '555555', '666666']) await state(running, code);
        const exists = await state(running, '777777');
        const missing = await state(running, '888888');
        assert.equal(exists.status, 429);
        assert.equal(missing.status, 429);
        assert.equal(exists.text, missing.text);
        assert.equal(exists.headers.get('retry-after'), missing.headers.get('retry-after'));
        // Im Protokoll steht es mit der gefragten Zahl: Raten fällt auf wie beim Beitritt
        assert.deepEqual(
            lines.filter((line) => line.text.startsWith('Zustandsabfrage ausgebremst')),
            [
                { level: 'warn', text: 'Zustandsabfrage ausgebremst: zu viele verschiedene Zahlen in einer Minute (777777, 127.0.0.1)' },
                { level: 'warn', text: 'Zustandsabfrage ausgebremst: zu viele verschiedene Zahlen in einer Minute (888888, 127.0.0.1)' },
            ],
        );
        // Der Beitritt hat sein eigenes Budget
        assert.equal((await running.call('POST', '/api/join', { body: { code: '777777', name: 'Anna' }, keepCookie: false })).status, 200);
    });
});

describe('Admin-Anmeldung', () => {
    // Ein Anmeldeversuch von einer bestimmten Adresse, ohne eine Sitzung mitzunehmen
    const attemptWith = (call) => (password, address, username = 'admin') =>
        call('POST', '/api/admin/login', {
            body: { username, password },
            headers: { 'X-Forwarded-For': address },
            keepCookie: false,
        });

    it('schützt die Verwaltung vor Unangemeldeten', async () => {
        const { call } = await start();
        assert.equal((await call('GET', '/api/admin/meetings', { keepCookie: false })).status, 401);
        assert.equal((await call('GET', '/api/admin/session', { keepCookie: false })).status, 401);
        assert.equal((await call('POST', '/api/admin/meetings', { body: createBody(), keepCookie: false })).status, 401);
        assert.equal((await call('POST', '/api/admin/meetings/123456/end', { keepCookie: false })).status, 401);
    });

    it('lehnt falsche Zugangsdaten ohne Sitzung ab', async () => {
        const { call, clock } = await start();
        for (const body of [
            { username: 'admin', password: 'falsches-passwort-123' },
            { username: 'root', password: 'richtiges-passwort-123' },
            { username: 'admin', password: '' },
            {},
        ]) {
            // Wartezeiten nach Fehlversuchen haben eigene Tests; hier zählt nur die Antwort
            clock.now += 15 * 60_000;
            const response = await call('POST', '/api/admin/login', { body, keepCookie: false });
            assert.equal(response.status, 401);
            assert.equal(response.headers.get('set-cookie'), null);
        }
    });

    it('setzt beim Anmelden einen schwer ausspähbaren Cookie', async () => {
        const { call, login, cookie } = await start();
        const response = await login();
        assert.equal(response.status, 200);
        assert.equal(response.body.user, 'admin');

        const setCookie = response.headers.get('set-cookie');
        assert.match(setCookie, /^meet_session=\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/);
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Strict/);
        assert.match(setCookie, /Path=\//);
        assert.match(setCookie, /Max-Age=28800/);
        assert.doesNotMatch(setCookie, /Secure/);
        assert.equal(cookie.includes(response.body.user), false);
    });

    it('setzt Secure nur bei HTTPS, und dort einen Namen, den nur diese Seite selbst setzen darf', async () => {
        const secure = await start({ config: testConfig({ secureCookies: true, baseUrl: 'https://meet.example' }) });
        // Die Vorsilbe __Host- nimmt der Browser nur von dieser einen Seite an: Keine andere
        // Seite derselben Domain kann ein Cookie unter diesem Namen unterschieben und so
        // die Anmeldung lahmlegen. Dafür verlangt er Secure, Path=/ und kein Domain
        assert.match(
            (await secure.login()).headers.get('set-cookie'),
            /^__Host-meet_session=\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/,
        );

        // Ohne HTTPS (lokal) würde der Browser diese Vorsilbe nicht annehmen
        const local = await start();
        assert.match((await local.login()).headers.get('set-cookie'), /^meet_session=\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/);
    });

    it('lässt die Sitzung nach 8 Stunden ablaufen', async () => {
        const { call, login, clock } = await start();
        await login();
        assert.equal((await call('GET', '/api/admin/session')).status, 200);
        clock.now = BASE_TIME + 8 * 60 * 60_000;
        assert.equal((await call('GET', '/api/admin/session')).status, 401);
    });

    it('macht die Sitzung beim Abmelden ungültig', async () => {
        const { call, login, cookie } = await start();
        await login();
        const oldCookie = cookie;

        const logout = await call('POST', '/api/admin/logout');
        assert.equal(logout.status, 200);
        assert.match(logout.headers.get('set-cookie'), /meet_session=;/);
        assert.equal((await call('GET', '/api/admin/session')).status, 401);

        // Auch wer den alten Wert kopiert hat, kommt nicht mehr hinein
        const replay = await call('GET', '/api/admin/session', { headers: { Cookie: oldCookie }, keepCookie: false });
        assert.equal(replay.status, 401);
    });

    it('verlangt nach dem dritten Fehler eine Wartezeit, in der auch das richtige Passwort nicht zählt', async () => {
        const { call, clock } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);

        for (let i = 1; i <= 2; i += 1) {
            const response = await attempt('falsches-passwort-123', '203.0.113.9');
            assert.equal(response.status, 401);
            assert.equal(response.body.retryAfterSec, undefined);
        }
        // Der dritte Fehler wird noch geprüft – und bringt die Wartezeit mit
        const third = await attempt('falsches-passwort-123', '203.0.113.9');
        assert.equal(third.status, 401);
        assert.equal(third.body.retryAfterSec, 30);

        const blocked = await attempt('richtiges-passwort-123', '203.0.113.9');
        assert.equal(blocked.status, 429);
        assert.equal(blocked.headers.get('retry-after'), '30');
        assert.equal(blocked.headers.get('set-cookie'), null);
        assert.match(blocked.body.error, /Bitte 30 Sekunden warten/);

        // Nach der Wartezeit ist das richtige Passwort wieder willkommen
        clock.now += 30_000;
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.9')).status, 200);
    });

    it('verdoppelt die Wartezeit mit jedem weiteren Fehler, höchstens 15 Minuten', async () => {
        const { call, clock } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        const waits = [];
        for (let i = 0; i < 9; i += 1) {
            const response = await attempt('falsches-passwort-123', '203.0.113.9');
            assert.equal(response.status, 401);
            waits.push(response.body.retryAfterSec ?? 0);
            // Wer raten will, muss jede Wartezeit abwarten, ehe wieder geprüft wird
            clock.now += (response.body.retryAfterSec ?? 0) * 1000;
        }
        assert.deepEqual(waits, [0, 0, 30, 60, 120, 240, 480, 900, 900]);
    });

    it('setzt die Wartezeit nach einer Stunde ohne Fehler oder nach einer Anmeldung zurück', async () => {
        const { call, clock } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        const fails = async () => {
            const response = await attempt('falsches-passwort-123', '203.0.113.9');
            assert.equal(response.status, 401);
            clock.now += (response.body.retryAfterSec ?? 0) * 1000;
            return response.body.retryAfterSec;
        };

        // Fünfter Fehler: 2 Minuten, sechster: 4 Minuten
        for (let i = 0; i < 5; i += 1) await fails();
        assert.equal(await fails(), 240);
        // Eine Stunde später ist alles vergessen: wieder drei frei, wieder 30 Sekunden
        clock.now += 60 * 60_000;
        assert.equal(await fails(), undefined);
        assert.equal(await fails(), undefined);
        assert.equal(await fails(), 30);

        // Die richtige Anmeldung stellt zurück
        clock.now += 30_000;
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.9')).status, 200);
        assert.equal(await fails(), undefined);
        assert.equal(await fails(), undefined);
        assert.equal(await fails(), 30);
    });

    it('zählt bei IPv6 einen Adressblock als einen Urheber', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        for (let i = 0; i < 3; i += 1) assert.equal((await attempt('falsches-passwort-123', '2001:db8:1:2::1')).status, 401);

        // Eine andere Adresse im selben Block wartet mit
        const sameBlock = await attempt('richtiges-passwort-123', '2001:db8:1:2:99:88:77:66');
        assert.equal(sameBlock.status, 429);
        assert.equal(sameBlock.headers.get('retry-after'), '30');
        // Ein anderer Block und IPv4 sind frei
        assert.equal((await attempt('richtiges-passwort-123', '2001:db8:1:3::1')).status, 200);
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.9')).status, 200);
    });

    it('zählt von der gemeldeten Adresse nur den Teil, den nginx selbst ergänzt hat', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        for (let i = 0; i < 3; i += 1) assert.equal((await attempt('falsches-passwort-123', '203.0.113.9')).status, 401);

        // Ein Besucher kann vor den von nginx ergänzten Teil eigene Angaben setzen. Die
        // letzte aber setzt nginx, und nur sie zählt: Die Wartezeit gilt weiter
        assert.equal((await attempt('richtiges-passwort-123', '198.51.100.7, 203.0.113.9')).status, 429);
        assert.equal((await attempt('richtiges-passwort-123', '127.0.0.1, 203.0.113.9')).status, 429);
    });

    it('meldet auch an, wenn mehrere richtige Anmeldungen gleichzeitig kommen', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        // Die Prüfungen laufen nur zu zweit gleichzeitig; die übrigen müssen warten und dürfen nicht hängen bleiben
        const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => attempt(ADMIN_PASSWORD, `203.0.113.${60 + i}`)));
        assert.deepEqual(
            burst.map((response) => response.status),
            Array(8).fill(200),
        );
    });

    it('pausiert die Anmeldung für alle, wenn aus drei Adressen geraten wird', async () => {
        const { call, clock } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);

        // Je Adresse drei Fehler: pausiert je Adresse, aber noch nicht für alle
        for (const address of ['203.0.113.21', '203.0.113.22', '203.0.113.23']) {
            for (let i = 0; i < 3; i += 1) assert.equal((await attempt('falsches-passwort-123', address)).status, 401);
        }
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.24')).status, 200);

        // Der zehnte Fehler aus einer vierten Adresse: jetzt ruht die Anmeldung für alle,
        // auch mit dem richtigen Passwort und von einer Adresse, die nie etwas falsch machte
        assert.equal((await attempt('falsches-passwort-123', '203.0.113.24')).status, 401);
        const paused = await attempt('richtiges-passwort-123', '203.0.113.99');
        assert.equal(paused.status, 429);
        assert.equal(paused.headers.get('retry-after'), '900');
        assert.equal(paused.headers.get('set-cookie'), null);
        assert.match(paused.body.error, /pausiert für alle: Bitte 15 Minuten warten/);

        // Nach einer Viertelstunde ist es vorbei
        clock.now += 15 * 60_000;
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.99')).status, 200);
    });

    it('kann von einer einzelnen Adresse nie die Pause für alle auslösen', async () => {
        const { call, clock } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);

        // Mehr als drei Stunden ununterbrochen, immer sobald die Wartezeit um ist
        for (let round = 0; round < 20; round += 1) {
            const response = await attempt('falsches-passwort-123', '203.0.113.9');
            assert.equal(response.status, 401);
            clock.now += (response.body.retryAfterSec ?? 0) * 1000;
            // Ein anderer kommt jederzeit mit dem richtigen Passwort hinein
            assert.equal((await attempt('richtiges-passwort-123', '203.0.113.10')).status, 200);
        }
    });

    it('protokolliert Fehlversuche und Wartezeiten mit Adresse, aber ohne Name und Passwort', async () => {
        const { log, lines } = captureLog();
        const { call } = await start({ config: testConfig({ trustProxy: true }), log });
        const attempt = attemptWith(call);
        for (let i = 0; i < 3; i += 1) await attempt('falsches-passwort-123', '203.0.113.9');
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.9')).status, 429);

        const text = lines.map((line) => `${line.level} ${line.text}`).join('\n');
        assert.match(text, /warn Anmeldung fehlgeschlagen \(203\.0\.113\.9\)/);
        assert.match(text, /warn Anmeldung für diese Adresse pausiert: Wartezeit 30 Sekunden nach 3 Fehlversuchen \(203\.0\.113\.9\)/);
        assert.match(text, /warn Anmeldung abgewiesen: Wartezeit nach Fehlversuchen, noch 30 Sekunden \(203\.0\.113\.9\)/);
        assert.equal(lines.length, 5);
        assert.equal(text.includes('passwort'), false);
        assert.equal(text.includes('admin'), false);
    });

    it('gibt auch bei fünfzig gleichzeitigen Anfragen nur drei Prüfungen je Adresse frei', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);

        // Wer hundert Anfragen auf einmal schickt, darf nicht hundertmal raten: Die Entscheidung
        // fällt, bevor das Passwort geprüft wird, nicht erst danach
        const burst = await Promise.all(Array.from({ length: 50 }, () => attempt('falsches-passwort-123', '203.0.113.9')));
        assert.equal(burst.filter((response) => response.status === 401).length, 3);
        assert.equal(burst.filter((response) => response.status === 429).length, 47);
        assert.ok(burst.filter((response) => response.status === 429).every((response) => Number(response.headers.get('retry-after')) >= 1));
        assert.equal((await attempt('richtiges-passwort-123', '203.0.113.9')).status, 429);
    });

    it('prüft bei einem gleichzeitigen Ansturm aus zehn Adressen genau zehn Versuche, dann pausiert die Anmeldung für alle', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        const attempt = attemptWith(call);
        const addresses = Array.from({ length: 10 }, (_, i) => `203.0.113.${20 + i}`);

        const burst = await Promise.all(addresses.flatMap((address) => [1, 2, 3].map(() => attempt('falsches-passwort-123', address))));
        assert.equal(burst.filter((response) => response.status === 401).length, 10);
        assert.equal(burst.filter((response) => response.status === 429).length, 20);
        const paused = await attempt('richtiges-passwort-123', '203.0.113.99');
        assert.equal(paused.status, 429);
        assert.equal(paused.headers.get('retry-after'), '900');
    });

    it('glaubt eine gemeldete Adresse nur, wenn die Anfrage vom eigenen Server kommt', () => {
        const build = (trustProxy) => createApp({ config: testConfig({ trustProxy }), store: newStore(), livekit: new FakeLiveKit() });
        const trust = build(true).get('trust proxy fn');

        // nginx auf demselben Server darf die Adresse des Besucher melden
        assert.equal(trust('127.0.0.1', 0), true);
        assert.equal(trust('::1', 0), true);
        assert.equal(trust('::ffff:127.0.0.1', 0), true);
        // Kommt die Anfrage von irgendwo anders, ist das die Adresse des Besuchers, und
        // eine mitgeschickte Angabe dazu ändert nichts
        assert.equal(trust('203.0.113.9', 0), false);
        assert.equal(trust('10.0.0.2', 0), false);
        // Ohne den Schalter wird nie eine gemeldete Adresse geglaubt
        assert.equal(build(false).get('trust proxy fn')('127.0.0.1', 0), false);
    });

    it('kennt die geschützten Schnittstellen nur in genau einer Schreibweise', async () => {
        const { call } = await start({ config: testConfig({ trustProxy: true }) });
        // nginx begrenzt /api/join und /api/admin/login als exakte Fundstellen. Eine andere
        // Schreibweise desselben Wegs muss deshalb auch beim Backend nirgends hinführen
        for (const url of ['/API/ADMIN/LOGIN', '/api/admin/login/', '/api/join/', '/API/JOIN']) {
            const response = await call('POST', url, {
                body: { username: 'admin', password: ADMIN_PASSWORD, code: '123456', name: 'Anna' },
                keepCookie: false,
            });
            assert.equal(response.status, 404, url);
            assert.equal(response.headers.get('set-cookie'), null);
        }
    });

    it('meldet nach einem Neustart des Backends jeden erneut an', async () => {
        const config = testConfig();
        const before = await start({ config });
        await before.login();
        const oldCookie = before.cookie;

        // Ein neuer Prozess mit denselben Einstellungen, wie nach einem Update
        const after = await start({ config });
        const response = await after.call('GET', '/api/admin/meetings', { headers: { Cookie: oldCookie }, keepCookie: false });
        assert.equal(response.status, 401);
        assert.equal((await after.login()).status, 200);
    });

    it('fasst abgewiesene Anmeldeversuche in der Wartezeit zusammen, statt das Protokoll fluten zu lassen', async () => {
        const { log, lines } = captureLog();
        const { call } = await start({ config: testConfig({ trustProxy: true }), log });
        const attempt = attemptWith(call);
        for (let i = 0; i < 3; i += 1) await attempt('falsches-passwort-123', '203.0.113.9');
        lines.length = 0;

        // Wer während der Wartezeit hämmert, bekommt immer „nein", darf aber keine 80 Zeilen erzeugen
        for (let i = 0; i < 80; i += 1) assert.equal((await attempt('falsches-passwort-123', '203.0.113.9')).status, 429);
        const refused = lines.filter((line) => line.text.includes('abgewiesen'));
        assert.equal(refused.filter((line) => !line.text.includes('unterdrückt')).length, 30);
        assert.equal(refused.filter((line) => line.text.includes('unterdrückt')).length, 1);
    });
});

describe('Admin: Meetings verwalten', () => {
    it('legt ein Meeting mit 6-stelliger Zahl und Link an', async () => {
        const { call } = await signedIn({ config: testConfig({ baseUrl: 'https://meet.example', secureCookies: true }) });
        const response = await call('POST', '/api/admin/meetings', { body: createBody(45) });

        assert.equal(response.status, 201);
        assert.match(response.body.meeting.code, /^\d{6}$/);
        assert.equal(response.body.meeting.title, 'Kundentermin');
        assert.equal(response.body.meeting.status, 'active');
        assert.equal(response.body.meeting.url, `https://meet.example/${response.body.meeting.code}`);
        assert.equal(response.body.meeting.participants, 0);
    });

    it('legt ein permanentes Meeting mit 8 Stellen ohne Zeitraum an, das nach Jahren noch offen ist', async () => {
        const { call, clock, livekit, store } = await signedIn();
        const response = await call('POST', '/api/admin/meetings', { body: { title: 'Familie', permanent: true } });
        assert.equal(response.status, 201);
        const { code } = response.body.meeting;
        assert.match(code, /^\d{8}$/);
        assert.equal(response.body.meeting.status, 'active');
        assert.equal(response.body.meeting.permanent, true);
        assert.equal('endsAt' in store.get(code), false);
        // Bis jemand beitritt, gibt es keinen Raum
        assert.equal(livekit.rooms.has(code), false);

        const change = await call('PATCH', `/api/admin/meetings/${code}`, { body: { endsAt: minutesFromNow(60) } });
        assert.equal(change.status, 409);

        clock.now += 3 * 365 * 24 * 60 * 60_000;
        assert.equal((await call('GET', `/api/meetings/${code}`)).body.meeting.status, 'active');
        const join = await call('POST', '/api/join', { body: { code, name: 'Anna' } });
        assert.equal(join.status, 200);
        assert.equal(join.body.meeting.endsAt, undefined);
        assert.equal(livekit.tokens.at(-1).ttlSeconds, 600);
        assert.equal((await call('GET', `/${code}`)).status, 200);
        assert.equal((await call('GET', '/1234567')).status, 404);
    });

    it('beendet ein permanentes Meeting endgültig', async () => {
        const { call } = await signedIn();
        const { code } = (await call('POST', '/api/admin/meetings', { body: { permanent: true } })).body.meeting;
        assert.equal((await call('POST', `/api/admin/meetings/${code}/end`)).body.meeting.status, 'ended');
        assert.equal((await call('POST', '/api/join', { body: { code, name: 'Anna' } })).status, 410);
    });

    it('nimmt in einem Meeting über der Zeit noch Leute auf; ein neues Ende macht es wieder normal', async () => {
        const { call, store, livekit } = await signedIn();
        store.add(meetingData('123456', minutesFromNow(-60), minutesFromNow(-10), { overtime: true }));
        livekit.join('123456', 'anna');
        assert.equal((await call('POST', '/api/join', { body: { code: '123456', name: 'Ben' } })).status, 200);
        assert.equal(livekit.tokens.at(-1).ttlSeconds, 60);
        assert.equal((await call('PATCH', '/api/admin/meetings/123456', { body: { endsAt: minutesFromNow(30) } })).status, 200);
        assert.equal(store.get('123456').overtime, undefined);
    });

    it('vergibt keine Zahl doppelt', async () => {
        const { call } = await signedIn();
        const codes = new Set();
        for (let i = 0; i < 25; i += 1) {
            const response = await call('POST', '/api/admin/meetings', { body: createBody(10 + i) });
            codes.add(response.body.meeting.code);
        }
        assert.equal(codes.size, 25);
    });

    it('lehnt unsinnige Zeiträume ab', async () => {
        const { call } = await signedIn();
        const cases = [
            { startsAt: minutesFromNow(30), endsAt: minutesFromNow(10) },
            { startsAt: minutesFromNow(0), endsAt: minutesFromNow(2) },
            { startsAt: minutesFromNow(0), endsAt: minutesFromNow(25 * 60) },
            { startsAt: minutesFromNow(-60), endsAt: minutesFromNow(-5) },
            { startsAt: 'morgen', endsAt: minutesFromNow(30) },
            {},
        ];
        for (const body of cases) {
            const response = await call('POST', '/api/admin/meetings', { body });
            assert.equal(response.status, 400, JSON.stringify(body));
            assert.ok(response.body.error.length > 5);
        }
    });

    it('listet Meetings mit Zustand und Belegung', async () => {
        const running = await signedIn();
        running.store.add(meetingData('222222', minutesFromNow(-20), minutesFromNow(40), { title: 'Jetzt' }));
        running.store.add(meetingData('111111', minutesFromNow(60), minutesFromNow(90), { title: 'Später' }));
        running.store.add(meetingData('333333', minutesFromNow(-90), minutesFromNow(-30), { title: 'Vorbei' }));
        running.livekit.join('222222', 'a');

        const response = await running.call('GET', '/api/admin/meetings');
        assert.equal(response.status, 200);
        assert.equal(response.body.maxParticipants, 5);
        // Gelistet in der Reihenfolge des Anfangs
        assert.deepEqual(
            response.body.meetings.map(({ code, title, status, participants }) => ({ code, title, status, participants })),
            [
                { code: '333333', title: 'Vorbei', status: 'ended', participants: 0 },
                { code: '222222', title: 'Jetzt', status: 'active', participants: 1 },
                { code: '111111', title: 'Später', status: 'scheduled', participants: 0 },
            ],
        );
    });

    it('beendet ein Meeting und wirft alle raus', async () => {
        const running = await signedIn();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        running.livekit.join('123456', 'a');

        const response = await running.call('POST', '/api/admin/meetings/123456/end');
        assert.equal(response.status, 200);
        assert.equal(response.body.meeting.status, 'ended');
        assert.equal(response.body.meeting.endedAt, minutesFromNow(0));
        assert.equal(response.body.meeting.closedAt, minutesFromNow(0));
        assert.deepEqual(running.livekit.deleted, ['123456']);
        assert.equal((await running.call('POST', '/api/join', { body: { code: '123456', name: 'Anna' } })).status, 410);
        assert.equal((await running.call('POST', '/api/admin/meetings/654321/end')).status, 404);
    });

    it('beendet ein Meeting auch, wenn LiveKit gerade nicht erreichbar ist', async () => {
        const running = await signedIn();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        running.livekit.failNext = true;

        const response = await running.call('POST', '/api/admin/meetings/123456/end');
        assert.equal(response.status, 200);
        assert.equal(response.body.meeting.status, 'ended');
        // Den Raum räumt später der Scheduler auf
        assert.equal(response.body.meeting.closedAt, undefined);
    });

    // ─── Zeitraum ändern ───

    it('verlängert ein laufendes Meeting und bringt den Raum das neue Ende bei', async () => {
        const { log, lines } = captureLog();
        const running = await signedIn({ log });
        running.store.add(meetingData('123456', minutesFromNow(-20), minutesFromNow(10)));
        running.livekit.join('123456', 'a');

        const response = await running.call('PATCH', '/api/admin/meetings/123456', { body: { endsAt: minutesFromNow(60) } });
        assert.equal(response.status, 200);
        assert.equal(response.body.informed, true);
        assert.equal(response.body.meeting.status, 'active');
        assert.equal(response.body.meeting.startsAt, minutesFromNow(-20));
        assert.equal(response.body.meeting.endsAt, minutesFromNow(60));
        assert.equal(response.body.meeting.participants, 1);
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(60));
        // Der Raum erfährt das neue Ende, die Seite im Meeting auch
        assert.equal(running.livekit.metadata.get('123456'), minutesFromNow(60));
        assert.equal(lines.some((line) => line.level === 'info' && /^Meeting 123456 geändert: .* bis /.test(line.text)), true);
    });

    it('verlegt ein geplantes Meeting', async () => {
        const running = await signedIn();
        running.store.add(meetingData('111111', minutesFromNow(30), minutesFromNow(90)));

        const response = await running.call('PATCH', '/api/admin/meetings/111111', { body: { startsAt: minutesFromNow(50), endsAt: minutesFromNow(120) } });
        assert.equal(response.status, 200);
        assert.equal(response.body.meeting.status, 'scheduled');
        assert.equal(response.body.meeting.startsAt, minutesFromNow(50));
        assert.equal(response.body.meeting.endsAt, minutesFromNow(120));
        // Den Raum gibt es noch nicht: Das Ende bekommt er, sobald ihn jemand betritt
        assert.equal(response.body.informed, true);
        assert.equal(running.livekit.metadata.size, 0);
        assert.equal((await running.call('POST', '/api/join', { body: { code: '111111', name: 'Anna' } })).status, 409);
    });

    it('öffnet ein abgelaufenes Meeting wieder und zählt dann wieder seine Leute', async () => {
        const running = await signedIn();
        running.store.add(meetingData('123456', minutesFromNow(-90), minutesFromNow(-30), { closedAt: minutesFromNow(-30) }));
        assert.equal((await running.call('POST', '/api/join', { body: { code: '123456', name: 'Anna' } })).status, 410);

        const response = await running.call('PATCH', '/api/admin/meetings/123456', { body: { startsAt: minutesFromNow(0), endsAt: minutesFromNow(30) } });
        assert.equal(response.status, 200);
        assert.equal(response.body.meeting.status, 'active');
        assert.equal(response.body.meeting.closedAt, undefined);
        assert.equal('closedAt' in running.store.get('123456'), false);

        assert.equal((await running.call('POST', '/api/join', { body: { code: '123456', name: 'Anna' } })).status, 200);
        running.livekit.join('123456', 'a');
        const list = await running.call('GET', '/api/admin/meetings');
        assert.equal(list.body.meetings.find((meeting) => meeting.code === '123456').participants, 1);
        assert.equal(running.livekit.metadata.get('123456'), minutesFromNow(30));
    });

    it('ändert nichts an einem Meeting, das die Verwaltung beendet hat', async () => {
        const running = await signedIn();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        await running.call('POST', '/api/admin/meetings/123456/end');

        const response = await running.call('PATCH', '/api/admin/meetings/123456', { body: { endsAt: minutesFromNow(60) } });
        assert.equal(response.status, 409);
        assert.match(response.body.error, /beendetes Meeting lässt sich nicht mehr ändern/);
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(30));
        assert.equal((await running.call('POST', '/api/join', { body: { code: '123456', name: 'Anna' } })).status, 410);
    });

    it('lehnt einen unsinnigen neuen Zeitraum ab und ändert dabei nichts', async () => {
        const running = await signedIn();
        running.store.add(meetingData('123456', minutesFromNow(-20), minutesFromNow(10)));
        running.store.add(meetingData('111111', minutesFromNow(30), minutesFromNow(90)));
        running.livekit.join('123456', 'a');
        const cases = [
            ['123456', { startsAt: minutesFromNow(5), endsAt: minutesFromNow(60) }, /nicht auf später verlegen/],
            ['123456', { endsAt: minutesFromNow(-20) }, /nach dem Anfang/],
            ['123456', { endsAt: minutesFromNow(-19) }, /mindestens 5 Minuten/],
            ['123456', { endsAt: minutesFromNow(24 * 60 - 20 + 5) }, /höchstens 24 Stunden/],
            ['111111', { endsAt: minutesFromNow(-1) }, /nach dem Anfang/],
            ['123456', {}, /Bitte Anfang oder Ende/],
            ['123456', { endsAt: null }, /Bitte Anfang und Ende/],
            ['123456', { endsAt: 'morgen' }, /Bitte Anfang und Ende/],
            // Ohne Zone hinge der Zeitpunkt von der Ortszeit des Servers ab
            ['123456', { endsAt: '2026-12-13T15:00:00' }, /Bitte Anfang und Ende/],
        ];
        for (const [code, body, error] of cases) {
            const response = await running.call('PATCH', `/api/admin/meetings/${code}`, { body });
            assert.equal(response.status, 400, JSON.stringify(body));
            assert.match(response.body.error, error);
        }
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(10));
        assert.equal(running.store.get('111111').endsAt, minutesFromNow(90));
        assert.equal(running.livekit.metadata.size, 0);
    });

    it('öffnet kein Meeting wieder, wenn schon die Zahl der offenen erreicht ist', async () => {
        const running = await signedIn({ config: testConfig({ limits: { ...testConfig().limits, maxOpenMeetings: 1 } }) });
        running.store.add(meetingData('123456', minutesFromNow(-90), minutesFromNow(-30)));
        running.store.add(meetingData('111111', minutesFromNow(-20), minutesFromNow(10)));

        const response = await running.call('PATCH', '/api/admin/meetings/123456', { body: { endsAt: minutesFromNow(20) } });
        assert.equal(response.status, 400);
        assert.match(response.body.error, /bereits 1 offene Meetings/);
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(-30));
    });

    it('schützt das Ändern vor Unangemeldeten, fremden Seiten und unbekannten Zahlen', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(-20), minutesFromNow(10)));
        const body = { endsAt: minutesFromNow(60) };

        assert.equal((await running.call('PATCH', '/api/admin/meetings/123456', { body, keepCookie: false })).status, 401);
        await running.login();
        assert.equal((await running.call('PATCH', '/api/admin/meetings/123456', { body, headers: { Origin: 'https://boese.example' } })).status, 403);
        assert.equal((await running.call('PATCH', '/api/admin/meetings/654321', { body })).status, 404);
        assert.equal((await running.call('PATCH', '/api/admin/meetings/abc', { body })).status, 404);
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(10));
        assert.equal(running.livekit.metadata.size, 0);
    });

    it('vermerkt es, wenn der Raum das neue Ende nicht erfahren konnte, und ändert trotzdem', async () => {
        const { log, lines } = captureLog();
        const running = await signedIn({ log });
        running.store.add(meetingData('123456', minutesFromNow(-20), minutesFromNow(10)));
        running.livekit.join('123456', 'a');
        running.livekit.failNext = true;

        const response = await running.call('PATCH', '/api/admin/meetings/123456', { body: { endsAt: minutesFromNow(60) } });
        assert.equal(response.status, 200);
        assert.equal(response.body.informed, false);
        assert.equal(running.store.get('123456').endsAt, minutesFromNow(60));
        assert.equal(lines.some((line) => line.level === 'error' && /Raum 123456 konnte nicht über das neue Ende informiert werden/.test(line.text)), true);
    });
});

describe('Herkunftsprüfung', () => {
    it('lehnt ändernde Anfragen von fremden Seiten ab', async () => {
        const running = await start();
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));

        const foreign = await running.call('POST', '/api/join', {
            body: { code: '123456', name: 'Anna' },
            headers: { Origin: 'https://boese.example' },
            keepCookie: false,
        });
        assert.equal(foreign.status, 403);

        const own = await running.call('POST', '/api/join', {
            body: { code: '123456', name: 'Anna' },
            headers: { Origin: 'http://meet.test' },
            keepCookie: false,
        });
        assert.equal(own.status, 200);
        // Lesezugriffe von fremden Seiten sind erlaubt, etwa für die Zustandsprüfung
        assert.equal((await running.call('GET', '/api/health', { headers: { Origin: 'https://boese.example' } })).status, 200);
    });

    it('schützt ändernde Anfragen unabhängig von der Methode', async () => {
        const { call, origin } = await start();
        for (const method of ['PUT', 'PATCH', 'DELETE']) {
            const response = await fetch(`${origin}/api/join`, { method, headers: { Origin: 'https://boese.example' } });
            assert.equal(response.status, 403, method);
        }
        // Ohne Herkunft gibt es keinen Grund zur Annahme einer Fremdseite; die Route fehlt dann trotzdem
        assert.equal((await fetch(`${origin}/api/join`, { method: 'PUT' })).status, 404);
    });

    it('schützt auch die Anmeldung', async () => {
        const { call } = await start();
        const response = await call('POST', '/api/admin/login', {
            body: { username: 'admin', password: 'richtiges-passwort-123' },
            headers: { Origin: 'https://boese.example' },
            keepCookie: false,
        });
        assert.equal(response.status, 403);
    });
});

describe('Seiten und Fehlerfälle', () => {
    it('liefert die Einstiegsseite für / und /<6-stellige Zahl>', async () => {
        const { call } = await start();
        for (const url of ['/', '/123456', '/123456/']) {
            const response = await call('GET', url);
            assert.equal(response.status, 200, url);
            assert.match(response.headers.get('content-type'), /text\/html/);
            assert.equal(response.headers.get('cache-control'), 'no-cache');
        }
        assert.match((await call('GET', '/')).text, /id="join-form"/);
    });

    it('liefert die Verwaltungsseite unter /admin', async () => {
        const { call } = await start();
        const response = await call('GET', '/admin');
        assert.equal(response.status, 200);
        assert.match(response.text, /id="login-form"/);
    });

    it('antwortet auf Unbekanntes mit 404', async () => {
        const { call } = await start();
        assert.equal((await call('GET', '/12345')).status, 404);
        assert.equal((await call('GET', '/1234567')).status, 404);
        const api = await call('GET', '/api/unbekannt');
        assert.equal(api.status, 404);
        assert.deepEqual(api.body, { error: 'Nicht gefunden.' });
    });

    it('lehnt kaputte und übergroße Anfragen ab', async () => {
        const { call, origin } = await start();
        const broken = await fetch(`${origin}/api/join`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{ kaputt',
        });
        assert.equal(broken.status, 400);
        assert.deepEqual(await broken.json(), { error: 'Ungültige Anfrage.' });

        const huge = await call('POST', '/api/join', { body: { name: 'a'.repeat(20_000), code: '123456' } });
        assert.equal(huge.status, 413);
    });

    it('gibt nur Dateien aus public/ frei', async () => {
        const { call } = await start();
        for (const url of ['/../server/app.js', '/server/app.js', '/.env', '/.git/config', '/data/meetings.json', '/css/../../server/config.js', '/.well-known/secret']) {
            const response = await call('GET', url);
            assert.equal(response.status, 404, url);
        }
        assert.equal((await call('GET', '/hintergruende/verzeichnis.json')).status, 200);
        assert.equal((await call('GET', '/')).headers.get('content-security-policy').includes("frame-ancestors 'none'"), true);
    });

    it('beantwortet auch HEAD-Anfragen auf die Zustandsprüfung', async () => {
        const { origin } = await start();
        const response = await fetch(`${origin}/api/health`, { method: 'HEAD' });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), '');
    });
});

describe('Protokoll', () => {
    const joinAs = (running, body, headers) => running.call('POST', '/api/join', { body, headers, keepCookie: false });

    it('nennt den Namen nur bei einem Versuch vor dem Anfang des Meetings', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log });
        running.store.add(meetingData('123456', minutesFromNow(5), minutesFromNow(35)));
        running.store.add(meetingData('222222', minutesFromNow(-5), minutesFromNow(25)));

        await joinAs(running, { code: '123456', name: 'Anna Geheim' });
        await joinAs(running, { code: '222222', name: 'Anna Geheim' });
        await joinAs(running, { code: '333333', name: 'Anna Geheim' });
        await joinAs(running, { code: '22222', name: 'Anna Geheim' });
        await joinAs(running, { code: '222222', name: '   ' });

        const withName = lines.filter((line) => line.text.includes('Anna'));
        assert.deepEqual(
            withName.map((line) => `${line.level} ${line.text.split(' (')[0]}`),
            ['warn Beitritt abgelehnt: Das Meeting hat noch nicht begonnen'],
        );
    });

    it('nennt bei abgelehnten Beitritten Grund, Zahl und Adresse, aber nie den Namen', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log });
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));

        await joinAs(running, { code: '654321', name: 'Anna Geheim' });
        await joinAs(running, { code: '123456', name: 'Anna Geheim' }, { 'X-Forwarded-For': '203.0.113.7' });
        await joinAs(running, { code: '12', name: 'Anna Geheim' });
        running.livekit.failNext = true;
        running.livekit.rooms.delete('123456');
        await joinAs(running, { code: '123456', name: 'Anna Geheim' });

        const text = lines.map((line) => `${line.level} ${line.text}`).join('\n');
        assert.match(text, /warn Beitritt abgelehnt: unbekannte Zahl \(/);
        assert.match(text, /info Beitritt 123456 von /);
        assert.match(text, /warn Beitritt abgelehnt: Name oder Meeting-Zahl fehlt/);
        assert.match(text, /error Beitritt 123456 fehlgeschlagen/);
        assert.equal(text.includes('Anna'), false);
    });

    it('meldet vom Absender verursachte Fehler als Warnung, nicht als Serverfehler', async () => {
        const { log, lines } = captureLog();
        const { call, origin } = await start({ log, config: testConfig({ trustProxy: true }) });
        const send = (body, headers = {}, method = 'POST', url = '/api/join') =>
            fetch(`${origin}${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.8', ...headers }, body });

        assert.equal((await send('{ kaputt')).status, 400);
        assert.equal((await send('x'.repeat(20_000))).status, 413);
        // Ein Zeichenformat, das der Server nicht liest
        const charset = await send('{}', { 'Content-Type': 'application/json; charset=iso-8859-1' });
        assert.equal(charset.status, 415);
        assert.deepEqual(await charset.json(), { error: 'Ungültige Anfrage.' });

        assert.deepEqual(
            lines.map((line) => line.level),
            ['warn', 'warn', 'warn'],
        );
        assert.match(lines[0].text, /Ungültige Anfrage \(kein lesbares JSON\) von 203\.0\.113\.8/);
        assert.match(lines[1].text, /Zu große Anfrage von 203\.0\.113\.8/);
        assert.match(lines[2].text, /Ungültige Anfrage \(charset\.unsupported\) von 203\.0\.113\.8/);
    });

    it('lässt sich nicht mit sinnlosen Anfragen überspülen: je Adresse 30 Meldungen je Minute, danach eine Zusammenfassung', async () => {
        const { log, lines } = captureLog();
        const { origin, clock } = await start({ log, config: testConfig({ trustProxy: true }) });
        const send = (address) =>
            fetch(`${origin}/api/join`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
                body: '{ kaputt',
            });

        for (let i = 0; i < 60; i += 1) assert.equal((await send('203.0.113.8')).status, 400);
        const single = lines.filter((line) => !line.text.includes('unterdrückt'));
        const summary = lines.filter((line) => line.text.includes('unterdrückt'));
        assert.equal(single.length, 30);
        assert.equal(summary.length, 1);
        assert.match(summary[0].text, /kein lesbares JSON\) von 203\.0\.113\.8 – weitere derartige Meldungen dieser Adresse in dieser Minute unterdrückt/);

        // Eine andere Adresse hat ihr eigenes Kontingent, und nach einer Minute beginnt die Zählung von vorn
        assert.equal((await send('203.0.113.9')).status, 400);
        clock.now += 60_000;
        assert.equal((await send('203.0.113.8')).status, 400);
        assert.equal(lines.filter((line) => !line.text.includes('unterdrückt')).length, 32);
    });

    it('protokolliert unerwartete Fehler mit allen Einzelheiten', async () => {
        const { log, lines } = captureLog();
        const running = await start({ log });
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        running.livekit.countParticipants = async () => {
            throw new RangeError('interner Testfehler');
        };

        const response = await joinAs(running, { code: '123456', name: 'Anna' });
        assert.equal(response.status, 503);
        assert.equal(lines.length, 1);
        assert.equal(lines[0].level, 'error');
        assert.match(lines[0].text, /Beitritt 123456 fehlgeschlagen.*RangeError: interner Testfehler/);
    });
});

describe('Admin: Begrenzungen', () => {
    it('lehnt das 51. offene Meeting ab', async () => {
        const running = await start();
        for (let i = 0; i < 50; i += 1) {
            running.store.add(meetingData(String(i + 1).padStart(6, '0'), minutesFromNow(0), minutesFromNow(30)));
        }
        await running.login();

        const response = await running.call('POST', '/api/admin/meetings', { body: createBody(20) });
        assert.equal(response.status, 400);
        assert.match(response.body.error, /bereits 50 offene Meetings/);

        // Beendete Meetings zählen nicht mit
        assert.equal((await running.call('POST', '/api/admin/meetings/000001/end')).status, 200);
        assert.equal((await running.call('POST', '/api/admin/meetings', { body: createBody(20) })).status, 201);
    });

    it('verlangt vom eigenen Server eine Zeitzone', async () => {
        const { call } = await signedIn();
        const response = await call('POST', '/api/admin/meetings', {
            body: { startsAt: '2026-12-13T15:00', endsAt: '2026-12-13T16:00' },
        });
        assert.equal(response.status, 400);
        assert.match(response.body.error, /Anfang und Ende/);
    });
});

describe('Sirene beim Beitritt (Homey)', () => {
    const join = (running, body) => running.call('POST', '/api/join', { body, keepCookie: false });
    const active = (running) => running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
    const sirene = { enabled: true, homeyId: 'abc123', event: 'meet_gong', tag: 'gong', repeat: 2, cooldownSeconds: 30 };
    // Der Webhook läuft nach der Antwort: kurz warten, bis er durch ist
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('ist ab Werk aus und klingelt dann nicht', async () => {
        const running = await signedIn();
        active(running);
        const response = await running.call('GET', '/api/admin/siren');
        assert.equal(response.status, 200);
        assert.equal(response.body.siren.enabled, false);
        assert.equal(response.body.siren.event, 'meet_gong');
        assert.equal((await join(running, { code: '123456', name: 'Anna' })).status, 200);
        await settle();
        assert.deepEqual(running.webhook.calls, []);
    });

    it('speichert die Einstellungen und klingelt beim Beitritt, mit Ruhezeit danach', async () => {
        const running = await signedIn();
        active(running);
        const saved = await running.call('PUT', '/api/admin/siren', { body: sirene });
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.body.siren, sirene);
        assert.deepEqual(running.store.getSetting('siren'), sirene);

        await join(running, { code: '123456', name: 'Anna' });
        await settle();
        assert.deepEqual(running.webhook.calls, [
            'https://webhook.homey.app/abc123/meet_gong?tag=gong',
            'https://webhook.homey.app/abc123/meet_gong?tag=gong',
        ]);

        // Innerhalb der Ruhezeit kein weiterer Gong, danach wieder
        running.clock.now += 10_000;
        await join(running, { code: '123456', name: 'Bert' });
        await settle();
        assert.equal(running.webhook.calls.length, 2);
        running.clock.now += 30_000;
        await join(running, { code: '123456', name: 'Clara' });
        await settle();
        assert.equal(running.webhook.calls.length, 4);
    });

    it('klingelt nicht bei der Rückkehr nach einem Verbindungsabbruch', async () => {
        const running = await signedIn();
        active(running);
        await running.call('PUT', '/api/admin/siren', { body: { ...sirene, cooldownSeconds: 0 } });
        assert.equal((await join(running, { code: '123456', name: 'Anna', rejoin: true })).status, 200);
        await settle();
        assert.deepEqual(running.webhook.calls, []);
    });

    it('lehnt ungültige Werte ab und verlangt zum Einschalten die Homey-ID', async () => {
        const running = await signedIn();
        const missing = await running.call('PUT', '/api/admin/siren', { body: { enabled: true } });
        assert.equal(missing.status, 400);
        const bad = await running.call('PUT', '/api/admin/siren', { body: { homeyId: 'abc/../x', event: 'meet_gong' } });
        assert.equal(bad.status, 400);
        const badEvent = await running.call('PUT', '/api/admin/siren', { body: { homeyId: 'abc', event: 'a b' } });
        assert.equal(badEvent.status, 400);
    });

    it('schützt die Einstellungen vor Unangemeldeten', async () => {
        const running = await start();
        assert.equal((await running.call('GET', '/api/admin/siren')).status, 401);
        assert.equal((await running.call('PUT', '/api/admin/siren', { body: sirene })).status, 401);
        assert.equal((await running.call('POST', '/api/admin/siren/test', { body: sirene })).status, 401);
    });

    it('sendet einen Probeton einmal und meldet, wenn Homey nicht antwortet', async () => {
        const running = await signedIn();
        const ok = await running.call('POST', '/api/admin/siren/test', { body: { ...sirene, tag: '' } });
        assert.equal(ok.status, 200);
        assert.deepEqual(running.webhook.calls, ['https://webhook.homey.app/abc123/meet_gong']);

        const failing = await signedIn({ webhook: fakeWebhook(500) });
        const response = await failing.call('POST', '/api/admin/siren/test', { body: sirene });
        assert.equal(response.status, 502);
    });
});

describe('Chat der Meetings (/api/meetings/:code/chat)', () => {
    const setup = async (options) => {
        const running = await start(options);
        running.store.add({ code: '12345678', permanent: true, title: '', startsAt: minutesFromNow(-10) });
        running.store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(30)));
        const url = (code) => `/api/meetings/${code}/chat`;
        return {
            ...running,
            read: (code = '12345678', extra) => running.call('GET', url(code), { keepCookie: false, ...extra }),
            write: (body, code = '12345678') => running.call('POST', url(code), { body, keepCookie: false }),
        };
    };

    it('nimmt Nachrichten an, ohne dass jemand im Meeting ist, und gibt sie in den Raum weiter', async () => {
        const { log, lines } = captureLog();
        const { read, write, livekit } = await setup({ log });
        assert.deepEqual((await read()).body, { messages: [] });

        const sent = await write({ id: 'abc-1', name: ' Thomas ', text: ' Wann hast du\nZeit? ' });
        const expected = { id: 'abc-1', name: 'Thomas', text: 'Wann hast du Zeit?', at: new Date(BASE_TIME).toISOString() };
        assert.equal(sent.status, 201);
        assert.deepEqual(sent.body, { messages: [expected] });
        assert.deepEqual((await read()).body, { messages: [expected] });
        assert.deepEqual(livekit.chats, [{ code: '12345678', ...expected }]);

        // Dieselbe Kennung noch einmal: nichts Neues
        assert.equal((await write({ id: 'abc-1', name: 'Thomas', text: 'nochmal' })).body.messages.length, 1);
        assert.equal(livekit.chats.length, 1);
        // Name und Text stehen nicht im Protokoll
        assert.equal(lines.some((line) => /Thomas|Zeit\?/.test(line.text)), false);
    });

    it('speichert auch, wenn LiveKit nicht erreichbar ist', async () => {
        const { write, livekit } = await setup();
        livekit.failNext = true;
        const sent = await write({ name: 'Kira', text: 'Morgen passt' });
        assert.equal(sent.status, 201);
        assert.match(sent.body.messages[0].id, /^[\w-]{1,80}$/);
    });

    it('lehnt leere Angaben, unbekannte Zahlen, noch nicht begonnene und beendete Meetings ab', async () => {
        const { read, write, store } = await setup();
        for (const body of [{}, { name: 'Kira' }, { text: 'Hallo' }, { name: ' ', text: 'x' }, { name: 'Kira', text: ' \n ' }]) {
            assert.equal((await write(body)).status, 400);
        }
        const join = { name: 'Kira', text: 'Hallo' };
        for (const code of ['99999999', 'abc']) {
            assert.equal((await read(code)).status, 404);
            assert.equal((await write(join, code)).status, 404);
        }
        store.add(meetingData('222222', minutesFromNow(10), minutesFromNow(30)));
        assert.equal((await read('222222')).status, 409);
        assert.equal((await write(join, '222222')).status, 409);
        store.update('12345678', { endedAt: minutesFromNow(0) });
        assert.equal((await read()).status, 410);
        assert.equal((await write(join)).status, 410);
    });

    it('ist kein Weg, Zahlen zu raten: Falsche zählen für die Sperre der Adresse', async () => {
        const { read, write, call } = await setup();
        const hello = { name: 'Kira', text: 'Hallo' };
        assert.equal((await read('20000001')).status, 404);
        assert.equal((await write(hello, '20000002')).status, 404);
        assert.equal((await read('20000003')).status, 404);
        for (const answer of [await read(), await write(hello), await call('GET', '/api/meetings/12345678', { keepCookie: false })]) {
            assert.equal(answer.status, 429);
            assert.equal(answer.body.retryAfterSec, 300);
        }
    });

    it('bremst eine Flut von Nachrichten', async () => {
        const { write, clock } = await setup();
        for (let i = 0; i < 30; i += 1) assert.equal((await write({ name: 'Kira', text: String(i) })).status, 201);
        assert.equal((await write({ name: 'Kira', text: 'zu viel' })).status, 429);
        clock.now += 61_000;
        assert.equal((await write({ name: 'Kira', text: 'geht wieder' })).status, 201);
    });

    it('zeigt der Verwaltung nur Zahl und Absender, und löscht den Chat beim Beenden', async () => {
        const { write, login, call, store } = await setup();
        await write({ name: 'Kira', text: 'Geheimes' });
        await login();
        const list = await call('GET', '/api/admin/meetings');
        const entry = list.body.meetings.find(({ code }) => code === '12345678');
        assert.deepEqual(entry.chatInfo, { count: 1, name: 'Kira', at: new Date(BASE_TIME).toISOString() });
        assert.equal(list.text.includes('Geheimes'), false);

        await call('POST', '/api/admin/meetings/12345678/end');
        assert.deepEqual(store.chat('12345678'), []);
    });

    it('hebt auch den Chat eines Meetings mit Zeitraum auf', async () => {
        const { read, write } = await setup();
        await write({ name: 'Anna', text: 'bin gleich zurück' }, '123456');
        assert.deepEqual((await read('123456')).body.messages.map(({ text }) => text), ['bin gleich zurück']);
    });

    it('entfernt eine Nachricht nur für den, der sie schrieb, und sagt es dem Raum', async () => {
        const { read, write, call, livekit, store } = await setup();
        const key = 'a'.repeat(32);
        const remove = (id, body) => call('DELETE', `/api/meetings/12345678/chat/${id}`, { body, keepCookie: false });
        await write({ id: 'mine', name: 'Thomas', text: 'vertipt', key });
        await write({ id: 'old', name: 'Thomas', text: 'ohne Schlüssel' });
        // Der Schlüssel geht nicht hinaus und liegt nicht offen in der Datei
        const seen = await read();
        assert.equal(/key|aaaa/i.test(seen.text), false);
        assert.equal(JSON.stringify(store.chat('12345678')).includes(key), false);

        for (const body of [{}, { key: 'b'.repeat(32) }, { key: store.chat('12345678')[0].keyHash }]) assert.equal((await remove('mine', body)).status, 403);
        assert.equal((await remove('mine', { key })).body.messages.length, 1);
        assert.deepEqual(livekit.chats.at(-1), { code: '12345678', remove: 'mine' });
        assert.equal((await remove('mine', { key })).status, 404);
        // Nachrichten aus 0.9.0 haben keinen Schlüssel und gehen trotzdem weg
        assert.deepEqual((await remove('old', { key })).body.messages, []);
    });

    it('lädt den Chat nach dem Beitritt auch dann, wenn vorher viele Zahlen getippt wurden', async () => {
        const { read, call } = await setup();
        assert.equal((await call('POST', '/api/join', { body: { code: '12345678', name: 'Thomas' }, keepCookie: false })).status, 200);
        for (let i = 0; i < 7; i += 1) await call('GET', `/api/meetings/9000000${i}`, { keepCookie: false });
        assert.equal((await read()).status, 200);
        // Eine Zahl, mit der von hier aus niemand beitrat, bleibt gebremst
        assert.equal((await read('123456')).status, 429);
    });

    it('sagt der Einstiegsseite, dass das Meeting permanent ist', async () => {
        const { call } = await setup();
        const state = async (code) => (await call('GET', `/api/meetings/${code}`, { keepCookie: false })).body.meeting.permanent;
        assert.deepEqual([await state('12345678'), await state('123456')], [true, undefined]);
    });
});

describe('Sperre gegen das Durchprobieren von Meeting-Zahlen', () => {
    const MINUTE = 60_000;
    const setup = async (options = {}) => {
        const running = await signedIn({ config: testConfig({ trustProxy: true }), ...options });
        running.store.add({ code: '12345678', permanent: true, title: '', startsAt: minutesFromNow(-10) });
        const from = (ip) => ({ headers: { 'X-Forwarded-For': ip }, keepCookie: false });
        const join = (code, ip = '203.0.113.5') => running.call('POST', '/api/join', { ...from(ip), body: { code, name: 'Anna' } });
        const ask = (code, ip = '203.0.113.5') => running.call('GET', `/api/meetings/${code}`, from(ip));
        // Immer neue falsche Zahlen
        let next = 20000000;
        const miss = async (count) => {
            for (let i = 0; i < count; i += 1) assert.equal((await join(String((next += 1)))).status, 404);
        };
        return { running, join, ask, miss };
    };

    it('sperrt nach je drei falschen Zahlen: 5 Minuten, 60 Minuten, dann jedes Mal 24 Stunden', async () => {
        const { log, lines } = captureLog();
        const { running, join, miss } = await setup({ log });
        for (const [minutes, text] of [[5, '5 Minuten'], [60, '60 Minuten'], [1440, '24 Stunden'], [1440, '24 Stunden']]) {
            await miss(3);
            // Auch die richtige Zahl gilt jetzt nicht, und die Antwort verrät sie nicht
            const right = await join('12345678');
            const wrong = await join('99999999');
            assert.equal(right.status, 429);
            assert.equal(right.text, wrong.text);
            assert.deepEqual(right.body, { error: `Zu viele falsche Meeting-Zahlen. Bitte ${text} warten.`, retryAfterSec: minutes * 60 });
            assert.equal(right.headers.get('retry-after'), String(minutes * 60));
            running.clock.now += minutes * MINUTE - 1000;
            assert.equal((await join('12345678')).status, 429);
            running.clock.now += 1000;
        }
        assert.equal((await join('12345678')).status, 200);
        assert.equal(lines.filter((line) => line.text.startsWith('Meeting-Zahlen: Adresse für')).length, 4);
    });

    it('zählt Beitritt und Zustandsabfrage zusammen, dieselbe falsche Zahl nur einmal, andere Adressen getrennt', async () => {
        const { join, ask } = await setup();
        for (let i = 0; i < 5; i += 1) assert.equal((await ask('20000001')).status, 404);
        for (let i = 0; i < 5; i += 1) assert.equal((await join('20000001')).status, 404);
        assert.equal((await ask('20000002')).status, 404);
        assert.equal((await join('20000003')).status, 404);
        assert.equal((await ask('12345678')).status, 429);
        assert.equal((await join('12345678')).status, 429);
        assert.equal((await join('12345678', '198.51.100.1')).status, 200);
    });

    it('lässt während der Sperre weiter hinein, wer seine Zahl schon kannte, setzt dadurch aber nichts zurück', async () => {
        const { join, miss } = await setup();
        await miss(2);
        assert.equal((await join('12345678')).status, 200);
        await miss(1);
        assert.equal((await join('12345678')).status, 200);
        assert.equal((await join('99999999')).status, 429);
    });

    it('zählt auch Zahlen, die während der Sperre schon gefragt wurden', async () => {
        const { running, ask, miss } = await setup();
        await miss(3);
        running.clock.now += 5 * MINUTE - 10_000;
        for (const code of ['30000001', '30000002', '30000003', '30000004']) assert.equal((await ask(code)).status, 429);
        running.clock.now += 10_000;
        for (const code of ['30000001', '30000002', '30000003']) assert.equal((await ask(code)).status, 404);
        assert.equal((await ask('30000004')).body.retryAfterSec, 3600);
    });

    it('beginnt nach der eingestellten Zeit ohne Fehler wieder mit der ersten Sperre', async () => {
        const { running, join, miss } = await setup();
        await miss(3);
        running.clock.now += 5 * MINUTE + 24 * 60 * MINUTE;
        await miss(3);
        assert.equal((await join('12345678')).body.retryAfterSec, 300);
    });

    it('lässt sich in der Verwaltung einstellen und gilt sofort; Ausschalten hebt Sperren auf', async () => {
        const { running, join, miss } = await setup();
        const defaults = { enabled: true, free: 3, firstMinutes: 5, secondMinutes: 60, longHours: 24, memoryHours: 24 };
        assert.deepEqual((await running.call('GET', '/api/admin/code-lock')).body.codeLock, defaults);

        const wanted = { enabled: true, free: 2, firstMinutes: 10, secondMinutes: 90, longHours: 48, memoryHours: 72 };
        const saved = await running.call('PUT', '/api/admin/code-lock', { body: { ...wanted, free: '2' } });
        assert.deepEqual(saved.body.codeLock, wanted);
        assert.deepEqual(running.store.getSetting('codeLock'), wanted);
        await miss(2);
        assert.equal((await join('12345678')).body.retryAfterSec, 600);

        await running.call('PUT', '/api/admin/code-lock', { body: { ...wanted, enabled: false } });
        assert.equal((await join('12345678')).status, 200);
        await miss(5);

        // Unsinnige Werte landen in den Grenzen, fehlende bei den Vorgaben
        const odd = await running.call('PUT', '/api/admin/code-lock', { body: { free: 0, firstMinutes: 'x', longHours: 99999 } });
        assert.deepEqual(odd.body.codeLock, { ...defaults, free: 1, longHours: 720 });
    });

    it('zeigt und ändert die Einstellungen nur angemeldet', async () => {
        const running = await start();
        assert.equal((await running.call('GET', '/api/admin/code-lock')).status, 401);
        assert.equal((await running.call('PUT', '/api/admin/code-lock', { body: {} })).status, 401);
    });
});

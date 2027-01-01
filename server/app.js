import crypto from 'node:crypto';
import express from 'express';
import path from 'node:path';
import { rootDir } from './config.js';
import {
    CODE_PATTERN,
    CODE_DIGITS,
    PERMANENT_CODE_DIGITS,
    statusOf,
    normalizeName,
    normalizeTitle,
    normalizeChatText,
    validateWindow,
    validateWindowChange,
    generateCode,
    adminMeeting,
    recordEarlyVisit,
} from './meetings.js';
import { verifyPassword, parseCookies, Sessions } from './auth.js';
import { RateLimiter, DistinctLimiter, addressKey } from './limiter.js';
import { BUILD, VERSION } from './version.js';
import { Lockout, ManyAddresses } from './lockout.js';
import { LiveKitService } from './livekit.js';

export const publicDir = path.join(rootDir, 'public');

const isoNow = (at) => new Date(at()).toISOString();

// Tag und Uhrzeit im Protokoll, in der Zeit des Rechners, auf dem der Server läuft – so
// wie der Zeitstempel jeder Zeile
const dayFormat = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

// Schutz der Anmeldung vor dem Durchprobieren von Passwörtern (siehe lockout.js): Je
// Adresse (bei IPv6: je Adressblock) drei Fehler frei, dann Wartezeit von 30 Sekunden,
// mit jedem weiteren Fehler verdoppelt, höchstens 15 Minuten. Wer die Adresse wechselt,
// fällt in die zweite Sperre: Zehn Fehler aus drei Adressen in einer Viertelstunde
// pausieren die Anmeldung für alle. Ein Einzelner kann das nie auslösen.
const LOGIN_LOCK = {
    address: { free: 3, baseMs: 30_000, maxMs: 15 * 60_000 },
    everywhere: { addresses: 3, total: 10, windowMs: 15 * 60_000 },
};
const EVERYONE = '*';

// Eine Wartezeit für Menschen: „30 Sekunden", „1 Minute", „15 Minuten"
const waitText = (ms) => {
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    if (seconds < 60) return `${seconds} Sekunden`;
    const minutes = Math.round(seconds / 60);
    if (minutes >= 120) return `${Math.round(minutes / 60)} Stunden`;
    return `${minutes} Minute${minutes === 1 ? '' : 'n'}`;
};

// Eine ganze Zahl aus einem Formular, in ihren Grenzen; ohne lesbare Zahl die Vorgabe
const wholeNumber = (value, fallback, min, max) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? fallback : Math.min(max, Math.max(min, parsed));
};

// ─── Sperre gegen das Durchprobieren von Meeting-Zahlen ──────
// Je Adresse (bei IPv6: je Adressblock): Nach `free` verschiedenen falschen Zahlen ist sie
// erst kurz gesperrt, nach weiteren `free` länger, danach jedes Mal lange (siehe Lockout).
// Die Einstellungen stehen in der Datei der Meetings (MeetingStore, Gruppe 'codeLock') und
// lassen sich in der Verwaltung ändern.
export const CODE_LOCK_DEFAULTS = {
    enabled: true,
    free: 3,
    firstMinutes: 5,
    secondMinutes: 60,
    longHours: 24,
    memoryHours: 24,
};

// Bringt die Einstellungen in ihre Grenzen; fehlende bekommen die Vorgaben
export function normalizeCodeLock(input = {}) {
    const whole = (name, max) => wholeNumber(input[name], CODE_LOCK_DEFAULTS[name], 1, max);
    return {
        enabled: typeof input.enabled === 'boolean' ? input.enabled : CODE_LOCK_DEFAULTS.enabled,
        free: whole('free', 20),
        firstMinutes: whole('firstMinutes', 1440),
        secondMinutes: whole('secondMinutes', 1440),
        longHours: whole('longHours', 720),
        memoryHours: whole('memoryHours', 720),
    };
}

// Dieselben Einstellungen, wie Lockout sie braucht
const codeLockOptions = (settings) => ({
    free: settings.free,
    steps: [settings.firstMinutes * 60_000, settings.secondMinutes * 60_000, settings.longHours * 60 * 60_000],
    memoryMs: settings.memoryHours * 60 * 60_000,
});

// ─── Sirene (Homey-Webhook) ──────────────────────────────────
// Betritt jemand ein laufendes Meeting, ruft Meet den Webhook von Homey auf:
// https://webhook.homey.app/<HOMEY-ID>/<EVENT>?tag=<TON>. In Homey startet das Event einen
// Flow, der die Sirene einen Ton spielen lässt. Welcher Ton, steht im Flow: entweder je
// Ton ein eigenes Event, oder ein Flow, der den mitgeschickten Tag auswertet. So ist es
// auch im MqlTradeMonitor angebunden (HomeyService). Die Einstellungen stehen in der
// Datei der Meetings (MeetingStore, Gruppe 'siren') und lassen sich in der Verwaltung ändern.
export const SIREN_DEFAULTS = {
    enabled: false,
    homeyId: '',
    event: 'meet_gong',
    tag: '',
    repeat: 1,
    cooldownSeconds: 30,
};
const SIREN_LIMITS = { repeatMax: 5, cooldownMaxSeconds: 3600, tagMaxLength: 60, pauseMs: 3000, timeoutMs: 5000 };

// Prüft die Einstellungen aus der Verwaltung. Liefert { siren, errors }; siren enthält
// immer alle Felder (fehlende mit den Vorgaben)
export function normalizeSiren(input = {}) {
    const errors = [];
    const text = (value) => (typeof value === 'string' ? value.trim() : '');

    const homeyId = text(input.homeyId);
    const event = text(input.event) || SIREN_DEFAULTS.event;
    // Steuerzeichen haben in einer Adresse nichts verloren
    const tag = text(input.tag).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, SIREN_LIMITS.tagMaxLength);
    const siren = {
        enabled: input.enabled === true,
        homeyId,
        event,
        tag,
        repeat: wholeNumber(input.repeat, SIREN_DEFAULTS.repeat, 1, SIREN_LIMITS.repeatMax),
        cooldownSeconds: wholeNumber(input.cooldownSeconds, SIREN_DEFAULTS.cooldownSeconds, 0, SIREN_LIMITS.cooldownMaxSeconds),
    };

    // Die Homey-ID und das Event werden Teil des Pfads: nur Buchstaben, Ziffern, - und _
    if (homeyId && !/^[A-Za-z0-9]{1,64}$/.test(homeyId)) errors.push('Die Homey-ID darf nur Buchstaben und Ziffern enthalten.');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(event)) errors.push('Der Event-Name darf nur Buchstaben, Ziffern, - und _ enthalten.');
    if (siren.enabled && !homeyId) errors.push('Zum Einschalten der Sirene fehlt die Homey-ID.');
    return { siren, errors };
}

// Adresse des Webhooks. Der Rechner ist fest: Meet ruft nie eine andere Adresse auf
export function sirenUrl(siren) {
    const url = new URL(`https://webhook.homey.app/${encodeURIComponent(siren.homeyId)}/${encodeURIComponent(siren.event)}`);
    if (siren.tag) url.searchParams.set('tag', siren.tag);
    return url.toString();
}

// Ruft den Webhook so oft auf wie eingestellt, mit kurzer Pause dazwischen. Liefert
// { ok, status } des letzten Aufrufs; wirft nie
export async function ringSiren(siren, webhook, { pauseMs = SIREN_LIMITS.pauseMs } = {}) {
    const url = sirenUrl(siren);
    let result = { ok: false, status: 0 };
    for (let i = 0; i < siren.repeat; i += 1) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
        try {
            const response = await webhook(url);
            result = { ok: Boolean(response?.ok), status: response?.status ?? 0 };
        } catch {
            result = { ok: false, status: 0 };
        }
    }
    return result;
}

// Der Aufruf des Webhooks im Betrieb: GET mit Zeitlimit
const homeyWebhook = (url) => fetch(url, { method: 'GET', signal: AbortSignal.timeout(SIREN_LIMITS.timeoutMs) });

// Fehler, der als JSON-Antwort mit Statuscode an den Client geht
export class ApiError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

// Leitet eine abgelehnte Promise an die Fehlerbehandlung von Express weiter
const handle = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};

// Sicherheitskopfzeilen für alle Antworten. connect-src muss die Adressen von LiveKit
// enthalten, weil der Browser von dort Ton und Bild lädt: die Leitung (ws:// bzw. wss://)
// und dieselbe Adresse über http(s). Letztere fragt die LiveKit-Bibliothek beim
// Wiederverbinden zuerst ab (/rtc/v1/validate); fehlt sie, scheitert jeder Versuch
// daran (gemessen am 13.12.2026: die Rückkehr dauerte 50 s statt weniger Sekunden).
function securityHeaders(config) {
    const connectSources = ["'self'"];
    try {
        const livekit = new URL(config.livekit.publicUrl);
        connectSources.push(livekit.origin);
        const twin = livekit.protocol === 'wss:' ? 'https:' : livekit.protocol === 'ws:' ? 'http:' : null;
        if (twin) connectSources.push(`${twin}//${livekit.host}`);
    } catch {
        // Ungültige Adressen werden beim Start gemeldet
    }
    const csp = [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        // wasm-unsafe-eval erlaubt ausschließlich WebAssembly. Das braucht die
        // Hintergrund-Erkennung (Weichzeichner, Hintergrundbilder); eigener
        // Skripttext bleibt damit verboten.
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self'",
        "img-src 'self' data:",
        "media-src 'self' blob:",
        "worker-src 'self'",
        `connect-src ${connectSources.join(' ')}`,
    ].join('; ');
    const headers = {
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
    };
    if (config.secureCookies) headers['Strict-Transport-Security'] = 'max-age=31536000';

    return (_req, res, next) => {
        res.set(headers);
        next();
    };
}

// Schutz vor Cross-Site-Anfragen: ändernde Requests müssen von der eigenen Seite kommen
function originGuard(config) {
    return (req, res, next) => {
        const { origin } = req.headers;
        const readOnly = req.method === 'GET' || req.method === 'HEAD';
        if (origin && !readOnly && origin !== config.baseUrl) {
            return res.status(403).json({ error: 'Ungültige Herkunft der Anfrage.' });
        }
        return next();
    };
}

const clientIp = (req) => (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/i, '');

const sendPage = (res, file) =>
    res.sendFile(path.join(publicDir, file), { headers: { 'Cache-Control': 'no-cache' } });

// Baut die komplette Express-App. Abhängigkeiten werden übergeben, damit sie in
// Tests austauschbar sind.
export function createApp({
    config,
    store,
    livekit,
    now = () => Date.now(),
    log = console,
    newCode = generateCode,
    webhook = homeyWebhook,
    sirenPauseMs,
}) {
    const app = express();
    const sessions = new Sessions({ secret: config.sessionSecret, ttlSeconds: config.limits.sessionTtlSeconds });
    const joinLimiter = new RateLimiter({ windowMs: 60_000, max: 20 });
    // Die Einstiegsseite fragt den Zustand ihres Meetings alle 15 Sekunden ab. Dafür ein
    // eigenes Budget je Adresse, damit die Abfrage nie in das der Beitritte schneidet
    const statusLimiter = new RateLimiter({ windowMs: 60_000, max: 30 });
    // Sie verrät aber, ob es eine Zahl gibt. Damit sie kein schneller Weg ist, Zahlen zu
    // raten, kommen von einer Adresse in einer Minute nur sechs verschiedene durch. Die
    // Seite fragt ja immer nur ihre eine
    const statusVariety = new DistinctLimiter({ windowMs: 60_000, max: 6 });
    // Beides begrenzt nur die einzelne Adresse. Wer mit vielen Adressen zugleich rät, läuft
    // in diese Grenze: Sie zählt alle falschen Zahlen zusammen, aus Beitritten und
    // Zustandsabfragen. Ist sie erreicht, sieht der Server bei keiner Zahl mehr nach, bis
    // wieder Platz ist – auch nicht bei einer richtigen, sonst verriete die Antwort sie.
    // Ausgenommen ist, wer von seiner Adresse aus schon nach einer richtigen Zahl fragte:
    // Der kommt mit dieser Zahl weiter hinein, etwa nach einem Verbindungsabbruch
    const wrongCodes = new RateLimiter({ windowMs: 60_000, max: config.limits.wrongCodesPerMinute });
    const knownCodes = new Set();
    // Die Sperre je Adresse nach wenigen falschen Zahlen, mit den Zeiten aus der Verwaltung
    let codeLockSettings = normalizeCodeLock(store.getSetting('codeLock'));
    const codeLock = new Lockout(codeLockOptions(codeLockSettings));
    // Sucht das Meeting zu einer Zahl. Eine unbekannte zählt als falsche, für die Sperre der
    // Adresse jede verschiedene einmal, für die gemeinsame Grenze mit countMiss. Wirft 429,
    // solange die Adresse gesperrt oder die gemeinsame Grenze erreicht ist. Jeder Weg, der
    // verrät, ob es eine Zahl gibt, muss hier durch
    const findMeeting = (code, ip, res, { countMiss = true } = {}) => {
        const key = addressKey(ip);
        const pair = `${key} ${code}`;
        const lockedMs = codeLockSettings.enabled ? codeLock.wait(key, now()) : 0;
        if (lockedMs > 0 && !knownCodes.has(pair)) {
            const retryAfterSec = Math.ceil(lockedMs / 1000);
            res.set('Retry-After', String(retryAfterSec));
            throw new ApiError(429, `Zu viele falsche Meeting-Zahlen. Bitte ${waitText(lockedMs)} warten.`, { retryAfterSec });
        }
        const limit = wrongCodes.check(EVERYONE, now());
        if (!limit.allowed && !knownCodes.has(pair)) {
            res.set('Retry-After', String(limit.retryAfterSec));
            warnAbout(ip, `Meeting-Zahl nicht geprüft: zu viele falsche Zahlen von allen Adressen zusammen (${ip})`);
            throw new ApiError(429, 'Zu viele Versuche. Bitte kurz warten.');
        }
        const meeting = store.get(code);
        if (meeting) {
            if (knownCodes.size >= 10_000) knownCodes.clear();
            knownCodes.add(pair);
            return meeting;
        }
        if (codeLockSettings.enabled) {
            const { waitMs, stage } = codeLock.miss(key, code, now());
            if (waitMs > 0) log.warn(`Meeting-Zahlen: Adresse für ${waitText(waitMs)} gesperrt, ${stage}. Sperre nach je ${codeLockSettings.free} falschen Zahlen (${ip})`);
        }
        if (countMiss) {
            wrongCodes.hit(EVERYONE, now());
            if (!wrongCodes.check(EVERYONE, now()).allowed) {
                log.warn(`Meeting-Zahlen werden kurz nicht mehr geprüft: ${config.limits.wrongCodesPerMinute} falsche in einer Minute, alle Adressen zusammen`);
            }
        }
        return undefined;
    };
    // Der Chat der Meetings: Lesen und Schreiben haben je ein eigenes Budget
    const chatReadLimiter = new RateLimiter({ windowMs: 60_000, max: 60 });
    const chatWriteLimiter = new RateLimiter({ windowMs: 60_000, max: 30 });
    // Sucht das Meeting, dessen Chat gefragt ist. Wer Zahlen rät, stößt hier an dieselben
    // Grenzen wie bei der Zustandsabfrage (statusVariety) und beim Beitritt (findMeeting)
    const findChatMeeting = (req, res, limiter) => {
        const ip = clientIp(req);
        const key = addressKey(ip);
        const { code } = req.params;
        if (!CODE_PATTERN.test(code)) throw new ApiError(404, 'Kein Meeting mit dieser Zahl gefunden.');
        const limit = limiter.hit(key, now());
        const variety = statusVariety.hit(key, code, now());
        // Wer die Zahl von hier aus schon richtig eingab, rät nicht: Nach einem Beitritt kommt
        // der Chat auch dann, wenn vorher viele andere Zahlen getippt wurden
        const guessing = !variety.allowed && !knownCodes.has(`${key} ${code}`);
        if (!limit.allowed || guessing) {
            res.set('Retry-After', String((limit.allowed ? variety : limit).retryAfterSec));
            warnAbout(ip, `Chat ausgebremst: zu viele Anfragen (${code}, ${ip})`);
            throw new ApiError(429, 'Zu viele Versuche. Bitte kurz warten.');
        }
        const meeting = findMeeting(code, ip, res, { countMiss: !variety.known });
        if (!meeting) throw new ApiError(404, 'Kein Meeting mit dieser Zahl gefunden.');
        const status = statusOf(meeting, now());
        if (status === 'scheduled') throw new ApiError(409, 'Das Meeting hat noch nicht begonnen.');
        if (status !== 'active') throw new ApiError(410, 'Dieses Meeting ist beendet.');
        return meeting;
    };
    // Jeder Browser schickt mit seinen Nachrichten einen geheimen Schlüssel mit. Gespeichert
    // wird nur sein Hash, und auch der geht nie hinaus
    const chatKeyHash = (key) =>
        typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) ? crypto.createHash('sha256').update(key).digest('hex') : null;
    const publicChat = (code) => store.chat(code).map(({ keyHash, ...message }) => message);
    const addressLock = new Lockout(LOGIN_LOCK.address);
    const everywhereLock = new ManyAddresses(LOGIN_LOCK.everywhere);

    // Die Sirene beim Beitritt: Nach einem Gong bleibt sie für die eingestellte Wartezeit
    // still, damit mehrere Beitritte kurz nacheinander nicht dauernd klingeln
    let lastGongAt = -Infinity;
    const sirenSettings = () => normalizeSiren({ ...SIREN_DEFAULTS, ...store.getSetting('siren') }).siren;
    const gongOnJoin = (code) => {
        const siren = sirenSettings();
        if (!siren.enabled || !siren.homeyId) return;
        const at = now();
        if (at - lastGongAt < siren.cooldownSeconds * 1000) return;
        lastGongAt = at;
        // Der Beitritt wartet nicht auf die Sirene
        ringSiren(siren, webhook, { pauseMs: sirenPauseMs }).then((result) => {
            if (result.ok) log.info(`Sirene beim Beitritt ${code} ausgelöst`);
            else log.warn(`Sirene beim Beitritt ${code} nicht erreicht (Status ${result.status || 'keine Antwort'})`);
        });
    };

    // Meldungen über Anfragen, die der Absender verschuldet hat, sind je Adresse begrenzt:
    // Mit einem Strom sinnloser Anfragen ließe sich sonst das Protokoll überspülen, und
    // die Spuren eines echten Angriffs verschwänden (Docker behält 5 Dateien je 10 MB).
    // Was über die Zahl hinausgeht, steht in einer Zeile zusammengefasst.
    const noiseLimiter = new RateLimiter({ windowMs: 60_000, max: 30 });
    const summarized = new Set();
    const warnAbout = (ip, message) => {
        const key = addressKey(ip);
        if (noiseLimiter.hit(key, now()).allowed) {
            summarized.delete(key);
            log.warn(message);
        } else if (!summarized.has(key)) {
            if (summarized.size >= 10_000) summarized.clear();
            summarized.add(key);
            log.warn(`${message} – weitere derartige Meldungen dieser Adresse in dieser Minute unterdrückt`);
        }
    };

    // Die Passwortprüfung belegt je Versuch 128 MiB Arbeitsspeicher. Höchstens zwei laufen
    // zur gleichen Zeit, die übrigen warten der Reihe nach: So bleibt der Bedarf auch bei
    // einem Ansturm begrenzt (die Wartezeiten nach Fehlversuchen lassen ohnehin nur wenige
    // Versuche zu).
    let checking = 0;
    const waitingChecks = [];
    const verifyInTurn = async (password, hash) => {
        if (checking >= 2) await new Promise((resolve) => waitingChecks.push(resolve));
        checking += 1;
        try {
            return await verifyPassword(password, hash);
        } finally {
            checking -= 1;
            waitingChecks.shift()?.();
        }
    };

    app.disable('x-powered-by');

    // Hinter nginx steht die Adresse des Besuchers in der Kopfzeile, die nginx ergänzt.
    // Geglaubt wird sie nur, wenn die Anfrage vom eigenen Server kommt (127.0.0.1, also
    // von nginx). Kommt sie von woanders, ist schon die Verbindung die Adresse des
    // Besuchers, und eine mitgeschickte Angabe könnte keine Begrenzung umgehen.
    app.set('trust proxy', config.trustProxy ? 'loopback' : false);

    // Die Pfade gelten nur in genau dieser Schreibweise: nginx begrenzt /api/join und
    // /api/admin/login als exakte Fundstellen. Über /API/JOIN käme man sonst zum
    // gleichen Handler, vorbei an dieser Begrenzung.
    app.set('case sensitive routing', true);
    app.set('strict routing', true);

    app.use(securityHeaders(config));
    app.use(originGuard(config));
    app.use('/api', (_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    app.use('/api', express.json({ limit: '16kb' }));

    // ─── Öffentliche Schnittstelle ───────────────────────────

    // Zustandsprüfung. Sie nennt auch Version und Stand: So lässt sich von außen ablesen,
    // ob auf dem Server die gewünschte Fassung läuft (Anleitung, „8. Alles prüfen")
    app.get('/api/health', (_req, res) => {
        res.json({ ok: true, version: VERSION, build: BUILD });
    });

    // Zustand eines Meetings für die Einstiegsseite (der Punkt am Feld mit der Zahl): offen,
    // noch nicht begonnen oder beendet. Es sagt nichts, was ein Beitrittsversuch nicht
    // auch sagte
    app.get(
        '/api/meetings/:code',
        handle((req, res) => {
            const ip = clientIp(req);
            const key = addressKey(ip);
            const limit = statusLimiter.hit(key, now());
            // Eine Zahl, die diese Adresse in dieser Minute noch nicht fragte, braucht einen
            // freien Platz. Wirre Pfade sind keine Zahl, sie belegen keinen
            const code = req.params.code;
            const wellFormed = CODE_PATTERN.test(code);
            const variety = wellFormed ? statusVariety.hit(key, code, now()) : limit;
            // Die Entscheidung fällt vor jedem Nachsehen: Die Antwort auf eine zu viel
            // gefragte Zahl sagt nicht, ob es das Meeting gibt
            if (!limit.allowed || !variety.allowed) {
                res.set('Retry-After', String((limit.allowed ? variety : limit).retryAfterSec));
                // Raten fällt so im Protokoll auf wie beim Beitritt. In Klammern steht die
                // gefragte Zahl; ein wirrer Pfad käme sonst ungeprüft ins Protokoll
                const asked = wellFormed ? `${code}, ` : '';
                const reason = limit.allowed ? 'zu viele verschiedene Zahlen in einer Minute' : 'zu viele Anfragen';
                warnAbout(ip, `Zustandsabfrage ausgebremst: ${reason} (${asked}${ip})`);
                throw new ApiError(429, 'Zu viele Versuche. Bitte kurz warten.');
            }
            // Der Titel und wer schon wartete, sieht nur die Verwaltung
            // Fragt die Seite dieselbe falsche Zahl weiter ab, zählt sie nur einmal
            const meeting = wellFormed ? findMeeting(code, ip, res, { countMiss: !variety.known }) : undefined;
            if (!meeting) throw new ApiError(404, 'Kein Meeting mit dieser Zahl gefunden.');
            res.json({
                meeting: {
                    code,
                    status: statusOf(meeting, now()),
                    startsAt: meeting.startsAt,
                    endsAt: meeting.endsAt,
                    // Dann zeigt die Einstiegsseite den Chat des Meetings (Vorabchat)
                    ...(meeting.permanent ? { permanent: true } : {}),
                },
            });
        }),
    );

    // Der Chat eines Meetings. Er liegt auf dem Server, solange das Meeting besteht: So ist er
    // auch nach dem Wiederkommen noch da, wenn zwischendurch niemand drin war. Bei permanenten
    // Meetings steht er schon auf der Einstiegsseite (Vorabchat). Zugang hat, wer die
    // Meeting-Zahl kennt: Mit ihr käme man auch ins Meeting selbst
    app.get(
        '/api/meetings/:code/chat',
        handle((req, res) => {
            const { code } = findChatMeeting(req, res, chatReadLimiter);
            res.json({ messages: publicChat(code) });
        }),
    );

    app.post(
        '/api/meetings/:code/chat',
        handle((req, res) => {
            const { code } = findChatMeeting(req, res, chatWriteLimiter);
            const body = req.body || {};
            const name = normalizeName(body.name, config.limits.nameMaxLength);
            const text = normalizeChatText(body.text, config.limits.chatTextMaxLength);
            if (!name || !text) throw new ApiError(400, 'Bitte Namen und Nachricht eingeben.');
            // Die Kennung vergibt der Browser: An ihr erkennen alle dieselbe Nachricht wieder,
            // auch wenn sie im Meeting schon direkt ankam
            const id = typeof body.id === 'string' && /^[\w-]{1,80}$/.test(body.id) ? body.id : crypto.randomUUID();
            const keyHash = chatKeyHash(body.key);
            const message = { id, name, text, at: isoNow(now), ...(keyHash ? { keyHash } : {}) };
            if (store.addChatMessage(code, message, config.limits.chatMaxMessages)) {
                // Name und Text gehören nicht ins Protokoll
                log.info(`Chatnachricht ${code} von ${clientIp(req)}`);
                // Wer gerade im Meeting ist, bekommt sie sofort. Gespeichert ist sie ohnehin
                livekit.sendChat(code, message).catch((err) => {
                    log.warn(`Chatnachricht ${code} nicht in den Raum weitergegeben: ${err?.message || err}`);
                });
            }
            res.status(201).json({ messages: publicChat(code) });
        }),
    );

    // Eine eigene Nachricht entfernen. Nur wer den Schlüssel hat, mit dem sie geschrieben wurde
    app.delete(
        '/api/meetings/:code/chat/:id',
        handle((req, res) => {
            const { code } = findChatMeeting(req, res, chatWriteLimiter);
            const message = store.chat(code).find(({ id }) => id === req.params.id);
            if (!message) throw new ApiError(404, 'Diese Nachricht gibt es nicht mehr.');
            // Nachrichten aus 0.9.0 haben noch keinen Schlüssel. Sonst bekäme ihr Verfasser sie nie mehr weg
            if (message.keyHash && message.keyHash !== chatKeyHash(req.body?.key)) throw new ApiError(403, 'Entfernen kann eine Nachricht nur, wer sie geschrieben hat.');
            store.removeChatMessage(code, message.id);
            log.info(`Chatnachricht ${code} entfernt von ${clientIp(req)}`);
            livekit.sendChatRemoval(code, message.id).catch((err) => {
                log.warn(`Entfernte Chatnachricht ${code} nicht in den Raum gemeldet: ${err?.message || err}`);
            });
            res.json({ messages: publicChat(code) });
        }),
    );

    app.post(
        '/api/join',
        handle(async (req, res) => {
            const ip = clientIp(req);
            const limit = joinLimiter.hit(addressKey(ip), now());
            if (!limit.allowed) {
                res.set('Retry-After', String(limit.retryAfterSec));
                throw new ApiError(429, 'Zu viele Versuche. Bitte kurz warten.');
            }

            const body = req.body || {};
            const code = typeof body.code === 'string' ? body.code.trim() : '';
            const name = normalizeName(body.name, config.limits.nameMaxLength);
            if (!CODE_PATTERN.test(code) || !name) {
                log.warn(`Beitritt abgelehnt: Name oder Meeting-Zahl fehlt bzw. ist ungültig (${ip})`);
                throw new ApiError(400, 'Bitte Namen und die 6- oder 8-stellige Meeting-Zahl eingeben.');
            }

            const meeting = findMeeting(code, ip, res);
            if (!meeting) {
                log.warn(`Beitritt abgelehnt: unbekannte Zahl (${ip})`);
                throw new ApiError(404, 'Kein Meeting mit dieser Zahl gefunden.');
            }

            const reject = (status, message, extra = {}) => {
                log.warn(`Beitritt abgelehnt: ${message} (${code}, ${ip})`);
                throw new ApiError(status, message, extra);
            };

            const before = statusOf(meeting, now());
            if (before === 'scheduled') {
                // Wer vor dem Anfang anklopft, soll die Verwaltung später sehen können
                // (recordEarlyVisit). Nur in diesem Fall steht der Name im Protokoll, dazu
                // der geplante Anfang: so steht dort, wer wann für welches Meeting wartete
                const at = now();
                try {
                    store.update(code, recordEarlyVisit(meeting, { name, at }));
                } catch (err) {
                    // Ohne die Festhaltung muss die Ablehnung trotzdem kommen
                    log.error(`Versuch vor dem Anfang ließ sich beim Meeting ${code} nicht festhalten:`, err);
                }
                log.warn(
                    `Beitritt abgelehnt: Das Meeting hat noch nicht begonnen (${code}, geplant ${dayFormat.format(new Date(meeting.startsAt))} um ${clockFormat.format(new Date(meeting.startsAt))} Uhr, ${name} versuchte es um ${clockFormat.format(new Date(at))} Uhr, ${ip})`,
                );
                throw new ApiError(409, 'Das Meeting hat noch nicht begonnen.', { startsAt: meeting.startsAt });
            }
            if (before === 'ended') reject(410, 'Dieses Meeting ist beendet.');

            const { maxParticipants, limits } = config;
            try {
                await livekit.ensureRoom(code, meeting.endsAt);
                const participants = await livekit.countParticipants(code);
                if (participants >= maxParticipants) {
                    reject(403, `Dieses Meeting ist voll (maximal ${maxParticipants} Personen).`);
                }
                // Während der LiveKit-Anfragen kann das Meeting beendet worden sein
                const at = now();
                const current = store.get(code);
                if (!current || statusOf(current, at) !== 'active') reject(410, 'Dieses Meeting ist beendet.');

                // Ein permanentes Meeting hat kein Ende: Das Token gilt so lange wie üblich
                const remainingSeconds = current.permanent
                    ? limits.tokenTtlMaxSeconds
                    : Math.floor((Date.parse(current.endsAt) - at) / 1000);
                const token = await livekit.joinToken({
                    room: code,
                    identity: LiveKitService.newIdentity(),
                    name,
                    ttlSeconds: Math.min(
                        Math.max(remainingSeconds, limits.tokenTtlMinSeconds),
                        limits.tokenTtlMaxSeconds,
                    ),
                });
                // Namen gehören nicht ins Protokoll: Zum Zuordnen genügen Zahl, Adresse und Zeit
                log.info(`Beitritt ${code} von ${ip}`);
                // Ein erneuter Beitritt nach Verbindungsabbruch (rejoin) ist niemand Neues
                if (body.rejoin !== true) gongOnJoin(code);
                res.json({
                    url: config.livekit.publicUrl,
                    token,
                    meeting: { code, endsAt: current.endsAt, maxParticipants },
                });
            } catch (err) {
                if (err instanceof ApiError) throw err;
                log.error(`Beitritt ${code} fehlgeschlagen (LiveKit nicht erreichbar):`, err);
                throw new ApiError(503, 'Der Meetingserver ist gerade nicht erreichbar. Bitte erneut versuchen.');
            }
        }),
    );

    // ─── Admin-Anmeldung ─────────────────────────────────────

    // Name des Anmelde-Cookies. Mit HTTPS trägt er die Vorsilbe __Host-: Dann nimmt der
    // Browser für diesen Namen nur Cookies von dieser Seite selbst, keine von einer
    // anderen Seite auf derselben Domain. Sonst könnte so eine ein gleichnamiges Cookie
    // unterschieben, das die Anmeldung lahmlegt.
    const SESSION_COOKIE = config.secureCookies ? '__Host-meet_session' : 'meet_session';
    const sessionValue = (req) => parseCookies(req.headers.cookie)[SESSION_COOKIE];

    const sessionCookie = (value, maxAge) => {
        const parts = [`${SESSION_COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
        if (config.secureCookies) parts.push('Secure');
        return parts.join('; ');
    };

    function requireAdmin(req, _res, next) {
        const value = sessionValue(req);
        if (!sessions.verify(value, now())) {
            return next(new ApiError(401, 'Nicht angemeldet.'));
        }
        req.sessionValue = value;
        return next();
    }

    app.post(
        '/api/admin/login',
        handle(async (req, res) => {
            const ip = clientIp(req);
            const key = addressKey(ip);

            // Während einer Wartezeit wird das Passwort nicht einmal geprüft: So gibt es
            // nichts mehr zu raten, und die Seite zeigt an, wie lange sie dauert
            const refuse = (ms, message) => {
                const retryAfterSec = Math.max(1, Math.ceil(ms / 1000));
                res.set('Retry-After', String(retryAfterSec));
                throw new ApiError(429, message, { retryAfterSec });
            };
            const everywhere = everywhereLock.wait(now());
            if (everywhere > 0) {
                warnAbout(ip, `Anmeldung abgewiesen: pausiert für alle, noch ${waitText(everywhere)} (${ip})`);
                refuse(everywhere, `Zu viele falsche Anmeldeversuche insgesamt. Die Anmeldung pausiert für alle: Bitte ${waitText(everywhere)} warten.`);
            }

            // Über die Zulassung wird entschieden, bevor das Passwort geprüft wird: Bekämen
            // hundert Anfragen auf einmal je eine Prüfung, wäre mit dem dritten Fehler noch
            // keiner fehlgeschlagen (siehe Lockout). `at` gehört zum Versuch wie ein Beleg.
            const at = now();
            const gate = addressLock.enter(key, at);
            if (!gate.allowed) {
                if (gate.reason === 'busy') {
                    warnAbout(ip, `Anmeldung abgewiesen: ein Versuch dieser Adresse läuft noch (${ip})`);
                    refuse(gate.waitMs, 'Ein Anmeldeversuch läuft noch. Bitte kurz warten.');
                }
                warnAbout(ip, `Anmeldung abgewiesen: Wartezeit nach Fehlversuchen, noch ${waitText(gate.waitMs)} (${ip})`);
                // refuse wirft stets, also endet hier jeder abgelehnte Versuch
                refuse(gate.waitMs, `Zu viele Fehlversuche. Bitte ${waitText(gate.waitMs)} warten, dann erneut versuchen.`);
            }
            everywhereLock.add(key, at);

            let correct = false;
            let failed = { failures: 0, waitMs: 0 };
            try {
                const body = req.body || {};
                const username = typeof body.username === 'string' ? body.username : '';
                const password = typeof body.password === 'string' ? body.password : '';
                // Das Passwort wird immer geprüft, auch bei unbekanntem Namen: so verrät die
                // Dauer nicht, ob der Name stimmt
                correct = (await verifyInTurn(password, config.adminPasswordHash)) && username === config.adminUser;
            } finally {
                // Jeder zugelassene Versuch wird gemeldet, auch wenn unerwartet etwas
                // dazwischenkommt (dann als Fehlversuch): Sonst gülte er für die Adresse
                // als ewig laufend.
                if (correct) {
                    // Die richtige Anmeldung stellt die Wartezeit dieser Adresse zurück. Was
                    // anderswo fehlgeschlagen ist, verfällt von selbst (eine Viertelstunde):
                    // ein Erfolgs-Login soll keinem Rater frisches Budget geben
                    addressLock.pass(key);
                    everywhereLock.remove(key, at);
                } else {
                    // Name und Passwort gehören nicht ins Protokoll
                    log.warn(`Anmeldung fehlgeschlagen (${ip})`);
                    failed = addressLock.fail(key, now());
                    if (failed.waitMs > 0) {
                        log.warn(`Anmeldung für diese Adresse pausiert: Wartezeit ${waitText(failed.waitMs)} nach ${failed.failures} Fehlversuchen (${ip})`);
                    }
                    if (everywhereLock.wait(now()) > 0) {
                        log.warn(`Anmeldung pausiert für alle: ${LOGIN_LOCK.everywhere.total} Versuche aus ${LOGIN_LOCK.everywhere.addresses} Adressen in kurzer Zeit`);
                    }
                }
            }
            if (!correct) {
                // Der Versuch, der die Wartezeit auslöst, war noch ein falscher: Er meldet
                // den Fehler und die Wartezeit, damit die Seite sie gleich zeigen kann
                const extra = failed.waitMs > 0 ? { retryAfterSec: Math.ceil(failed.waitMs / 1000) } : {};
                throw new ApiError(401, 'Benutzername oder Passwort ist falsch.', extra);
            }

            res.setHeader('Set-Cookie', sessionCookie(sessions.issue(now()), config.limits.sessionTtlSeconds));
            log.info(`Admin angemeldet (${ip})`);
            res.json({ ok: true, user: config.adminUser });
        }),
    );

    app.post(
        '/api/admin/logout',
        handle(async (req, res) => {
            sessions.revoke(sessionValue(req));
            res.setHeader('Set-Cookie', sessionCookie('', 0));
            res.json({ ok: true });
        }),
    );

    app.get('/api/admin/session', requireAdmin, (req, res) => {
        res.json({ authenticated: true, user: config.adminUser });
    });

    // ─── Admin: Meetings verwalten ───────────────────────────

    const withParticipants = async (meeting, at) => {
        let participants = 0;
        if (!meeting.closedAt && statusOf(meeting, at) === 'active') {
            participants = await livekit.countParticipants(meeting.code).catch(() => 0);
        }
        return { ...adminMeeting(meeting, config.baseUrl, at), participants };
    };

    app.get(
        '/api/admin/meetings',
        requireAdmin,
        handle(async (_req, res) => {
            const at = now();
            const meetings = await Promise.all(store.all().map((meeting) => withParticipants(meeting, at)));
            res.json({ meetings, maxParticipants: config.maxParticipants });
        }),
    );

    app.post(
        '/api/admin/meetings',
        requireAdmin,
        handle(async (req, res) => {
            const at = now();
            const body = req.body || {};
            // Ein permanentes Meeting ist sofort offen und läuft nie ab. Es hat keinen Zeitraum
            const permanent = body.permanent === true;
            const errors = permanent ? [] : validateWindow(body, at);
            if (errors.length) throw new ApiError(400, errors[0], { errors });

            const open = store.all().filter((meeting) => statusOf(meeting, at) !== 'ended');
            if (open.length >= config.limits.maxOpenMeetings) {
                throw new ApiError(400, `Es gibt bereits ${config.limits.maxOpenMeetings} offene Meetings.`);
            }

            // Vergebene Zahlen werden erst nach 30 Tagen wieder frei gegeben
            const code = newCode(
                (candidate) => Boolean(store.get(candidate)),
                undefined,
                permanent ? PERMANENT_CODE_DIGITS : CODE_DIGITS,
            );
            const meeting = store.add({
                code,
                title: normalizeTitle(body.title, config.limits.titleMaxLength),
                ...(permanent
                    ? { permanent: true, startsAt: new Date(at).toISOString() }
                    : {
                          startsAt: new Date(Date.parse(body.startsAt)).toISOString(),
                          endsAt: new Date(Date.parse(body.endsAt)).toISOString(),
                      }),
                createdAt: isoNow(now),
            });
            log.info(`Meeting ${code} angelegt${permanent ? ' (permanent)' : ''}`);
            res.status(201).json({ meeting: await withParticipants(meeting, at) });
        }),
    );

    // Zeitraum ändern: verlängern, verlegen, ein abgelaufenes Meeting wieder öffnen. Was
    // die Verwaltung selbst beendet hat, bleibt beendet (409).
    app.patch(
        '/api/admin/meetings/:code',
        requireAdmin,
        handle(async (req, res) => {
            const at = now();
            const meeting = CODE_PATTERN.test(req.params.code) ? store.get(req.params.code) : undefined;
            if (!meeting) throw new ApiError(404, 'Meeting nicht gefunden.');
            if (meeting.endedAt) throw new ApiError(409, 'Ein beendetes Meeting lässt sich nicht mehr ändern.');
            if (meeting.permanent) throw new ApiError(409, 'Ein permanentes Meeting hat keinen Zeitraum.');

            const body = req.body || {};
            const errors = validateWindowChange(meeting, body, at);
            if (errors.length) throw new ApiError(400, errors[0], { errors });

            // Ein abgelaufenes Meeting wird wieder geöffnet: Dafür gilt die Zahl der offenen
            if (statusOf(meeting, at) === 'ended') {
                const open = store.all().filter((other) => other.code !== meeting.code && statusOf(other, at) !== 'ended').length;
                if (open >= config.limits.maxOpenMeetings) {
                    throw new ApiError(400, `Es gibt bereits ${config.limits.maxOpenMeetings} offene Meetings.`);
                }
            }

            const iso = (value) => new Date(Date.parse(value)).toISOString();
            const updated = store.update(meeting.code, {
                ...(body.startsAt !== undefined ? { startsAt: iso(body.startsAt) } : {}),
                ...(body.endsAt !== undefined ? { endsAt: iso(body.endsAt) } : {}),
                // Das Meeting läuft wieder oder beginnt später: Sein Raum war vielleicht
                // geschlossen (die Zeit war abgelaufen), er gilt wieder als offen
                closedAt: undefined,
                // Mit dem neuen Ende ist es nicht mehr über der Zeit
                overtime: undefined,
            });
            // Alle im Raum sollen das neue Ende erfahren. Klappt es nicht, steht es beim
            // nächsten Beitritt; die Verwaltung erfährt es (informed)
            let informed = true;
            try {
                await livekit.setEndsAt(updated.code, updated.endsAt);
            } catch (err) {
                informed = false;
                log.error(`Raum ${updated.code} konnte nicht über das neue Ende informiert werden:`, err);
            }
            log.info(`Meeting ${updated.code} geändert: ${updated.startsAt} bis ${updated.endsAt}`);
            res.json({ meeting: await withParticipants(updated, at), informed });
        }),
    );

    app.post(
        '/api/admin/meetings/:code/end',
        requireAdmin,
        handle(async (req, res) => {
            const meeting = CODE_PATTERN.test(req.params.code) ? store.get(req.params.code) : undefined;
            if (!meeting) throw new ApiError(404, 'Meeting nicht gefunden.');

            // Den Raum sofort auflösen. Erreicht LiveKit nicht, übernimmt der Scheduler.
            // Der gespeicherte Chat geht mit dem Meeting
            const patch = { endedAt: meeting.endedAt || isoNow(now), chat: undefined };
            try {
                await livekit.deleteRoom(meeting.code);
                if (!meeting.closedAt) patch.closedAt = isoNow(now);
            } catch (err) {
                log.error(`Raum ${meeting.code} konnte nicht beendet werden:`, err);
            }
            const updated = store.update(meeting.code, patch);
            log.info(`Meeting ${meeting.code} beendet`);
            res.json({ meeting: adminMeeting(updated, config.baseUrl, now()) });
        }),
    );

    // ─── Admin: Sirene (Homey) ───────────────────────────────

    app.get('/api/admin/siren', requireAdmin, (_req, res) => {
        res.json({ siren: sirenSettings() });
    });

    app.put(
        '/api/admin/siren',
        requireAdmin,
        handle(async (req, res) => {
            const { siren, errors } = normalizeSiren(req.body || {});
            if (errors.length) throw new ApiError(400, errors[0], { errors });
            const saved = store.setSetting('siren', siren);
            log.info(`Sirene ${saved.enabled ? 'eingeschaltet' : 'ausgeschaltet'} (Event ${saved.event})`);
            res.json({ siren: saved });
        }),
    );

    // Probeton mit den Werten aus dem Formular, auch ungespeichert. Einmal, ohne Wiederholung
    app.post(
        '/api/admin/siren/test',
        requireAdmin,
        handle(async (req, res) => {
            const { siren, errors } = normalizeSiren({ ...(req.body || {}), enabled: false });
            if (!siren.homeyId) errors.unshift('Für den Probeton fehlt die Homey-ID.');
            if (errors.length) throw new ApiError(400, errors[0], { errors });
            const result = await ringSiren({ ...siren, repeat: 1 }, webhook);
            if (!result.ok) {
                log.warn(`Probeton der Sirene fehlgeschlagen (Status ${result.status || 'keine Antwort'})`);
                throw new ApiError(502, `Homey hat nicht geantwortet (Status ${result.status || 'keine Antwort'}).`);
            }
            log.info(`Probeton der Sirene gesendet (Event ${siren.event})`);
            res.json({ ok: true });
        }),
    );

    // ─── Admin: Sperre gegen das Durchprobieren ──────────────

    app.get('/api/admin/code-lock', requireAdmin, (_req, res) => {
        res.json({ codeLock: codeLockSettings });
    });

    // Neue Zeiten gelten ab der nächsten Sperre; eine laufende behält ihr Ende. Ausschalten
    // hebt alle Sperren auf
    app.put(
        '/api/admin/code-lock',
        requireAdmin,
        handle(async (req, res) => {
            codeLockSettings = normalizeCodeLock(store.setSetting('codeLock', normalizeCodeLock(req.body || {})));
            Object.assign(codeLock, codeLockOptions(codeLockSettings));
            if (!codeLockSettings.enabled) codeLock.entries.clear();
            log.info(`Sperre gegen das Durchprobieren von Meeting-Zahlen ${codeLockSettings.enabled ? 'eingeschaltet' : 'ausgeschaltet'}`);
            res.json({ codeLock: codeLockSettings });
        }),
    );

    // ─── Seiten ──────────────────────────────────────────────

    // /123456 (oder /12345678) zeigt die Einstiegsseite mit ausgefüllter Meeting-Zahl. Die Seiten (nicht
    // die Schnittstellen) nehmen den Schrägstrich am Ende und jede Schreibweise an.
    app.get(/^\/(?:\d{6}|\d{8})\/?$/i, (_req, res) => sendPage(res, 'index.html'));
    app.get('/', (_req, res) => sendPage(res, 'index.html'));
    app.get(/^\/admin\/?$/i, (_req, res) => sendPage(res, 'admin.html'));
    app.use(express.static(publicDir, { index: false }));

    app.use('/api', (_req, res) => {
        res.status(404).json({ error: 'Nicht gefunden.' });
    });
    app.use((_req, res) => {
        res.status(404).type('text/plain').send('Nicht gefunden');
    });

    // ─── Fehlerbehandlung ────────────────────────────────────

    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (err instanceof ApiError) {
            return res.status(err.status).json({ error: err.message, ...err.extra });
        }
        // Vom Absender verschuldet: je Adresse begrenzt protokolliert (siehe warnAbout)
        const ip = clientIp(req);
        if (err?.type === 'entity.parse.failed') {
            warnAbout(ip, `Ungültige Anfrage (kein lesbares JSON) von ${ip}`);
            return res.status(400).json({ error: 'Ungültige Anfrage.' });
        }
        if (err?.type === 'entity.too.large') {
            warnAbout(ip, `Zu große Anfrage von ${ip}`);
            return res.status(413).json({ error: 'Anfrage zu groß.' });
        }
        // Weitere vom Absender verursachte Fehler (etwa ein nicht unterstütztes
        // Zeichenformat): melden, aber nicht als Serverfehler zählen
        if (err?.status >= 400 && err.status < 500) {
            warnAbout(ip, `Ungültige Anfrage (${err.type || err.message}) von ${ip}`);
            return res.status(err.status).json({ error: 'Ungültige Anfrage.' });
        }
        log.error('Unerwarteter Fehler:', err);
        return res.status(500).json({ error: 'Es ist ein unerwarteter Fehler aufgetreten.' });
    });

    return app;
}

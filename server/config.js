import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPasswordHash } from './auth.js';

// Projektwurzel = ein Ordner über server/
export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Festwerte für den Ablauf rund um ein Meeting
export const limits = {
    nameMaxLength: 40,
    titleMaxLength: 80,
    meetingMinMinutes: 5,
    meetingMaxMinutes: 24 * 60,
    maxOpenMeetings: 50,
    sessionTtlSeconds: 8 * 60 * 60,
    retentionDays: 30,
    // Sekunden, die ein LiveKit-Raum ohne Teilnehmer offen bleibt
    roomEmptyTimeout: 300,
    // Sekunden, die ein LiveKit-Raum nach dem letzten Teilnehmer offen bleibt
    roomDepartureTimeout: 60,
    // Sekunden, die ein Meeting nach abgelaufener Zeit noch offen bleibt, wenn niemand
    // mehr drin ist: Wer nur kurz die Verbindung verlor, kommt so wieder hinein
    overtimeEmptySeconds: 60,
    // Falsche Meeting-Zahlen je Minute, über alle Adressen zusammen. Danach nimmt der
    // Server kurz keine neuen Zahlen an: Raten mit vielen Adressen lohnt sich so nicht
    wrongCodesPerMinute: 100,
    // Der Chat eines permanenten Meetings liegt auf dem Server: Zeichen je Nachricht (wie
    // CHAT_MAX_LENGTH im Browser) und wie viele Nachrichten je Meeting bleiben (die neuesten)
    chatTextMaxLength: 500,
    chatMaxMessages: 500,
    tokenTtlMinSeconds: 60,
    tokenTtlMaxSeconds: 600,
};

// Lädt .env aus dem Projektwurzelverzeichnis. Bereits gesetzte Umgebungsvariablen
// (z. B. aus docker-compose) haben Vorrang.
export function loadDotEnv(file = path.join(rootDir, '.env')) {
    if (process.env.NODE_ENV !== 'test' && fs.existsSync(file)) process.loadEnvFile(file);
}

const clampInt = (value, fallback, min, max) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? fallback : Math.min(max, Math.max(min, parsed));
};

// Fasst die Einstellungen aus den Umgebungsvariablen zusammen
export function loadConfig(env = process.env) {
    const port = clampInt(env.PORT, 3005, 1, 65535);
    const secure = (env.BASE_URL || '').startsWith('https://');

    // Auffälligkeiten beim Lesen, die den Start verhindern sollen
    const issues = [];
    let baseUrl;
    try {
        baseUrl = new URL(env.BASE_URL || `http://localhost:${port}`).origin;
    } catch {
        baseUrl = `http://localhost:${port}`;
        if (env.BASE_URL) issues.push(`BASE_URL ist keine gültige Adresse: ${env.BASE_URL}`);
    }

    // Ohne BASE_URL läuft alles lokal: der Browser verbindet sich dann direkt mit
    // dem LiveKit-Testserver. Mit BASE_URL leitet nginx /rtc an LiveKit weiter.
    let livekitPublicUrl = env.LIVEKIT_PUBLIC_URL || '';
    if (!livekitPublicUrl) {
        livekitPublicUrl = env.BASE_URL ? baseUrl.replace(/^http/, 'ws') : 'ws://localhost:7880';
    }

    return {
        port,
        baseUrl,
        // Meet gehört hinter nginx auf demselben Server und lauscht deshalb nur auf
        // localhost. (Von außen erreichbar, fiele es hinter der Firewall und deren
        // Begrenzungen zurück.)
        bind: env.HOST || '127.0.0.1',
        secureCookies: secure,
        // Hinter nginx liefert erst der Proxy die echte Adresse des Clients
        trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY !== 'false' : secure,
        dataDir: path.resolve(rootDir, env.DATA_DIR || 'data'),
        adminUser: env.ADMIN_USER || 'admin',
        adminPasswordHash: env.ADMIN_PASSWORD_HASH || '',
        sessionSecret: env.SESSION_SECRET || '',
        livekit: {
            url: env.LIVEKIT_URL || 'http://127.0.0.1:7880',
            publicUrl: livekitPublicUrl,
            apiKey: env.LIVEKIT_API_KEY || '',
            apiSecret: env.LIVEKIT_API_SECRET || '',
        },
        maxParticipants: clampInt(env.MAX_PARTICIPANTS, 5, 2, 5),
        limits,
        issues,
    };
}

// Einstellungen, ohne die der Server nicht starten soll
export function configProblems(config) {
    const problems = [...config.issues];
    if (!config.adminPasswordHash) {
        problems.push('ADMIN_PASSWORD_HASH fehlt (erzeugen mit: npm run hash-password).');
    } else if (!isPasswordHash(config.adminPasswordHash)) {
        // Mit einem kaputten Hash liefe der Server an, ließe aber niemanden mehr hinein
        problems.push(
            'ADMIN_PASSWORD_HASH hat nicht die Form scrypt$N$r$p$salz$hash; damit würde keine Anmeldung gelingen. ' +
                'In .env gehört der Wert in einfache Anführungszeichen: Docker Compose ersetzt sonst alles nach einem $.',
        );
    }
    if (config.sessionSecret.length < 32) {
        problems.push('SESSION_SECRET fehlt oder ist kürzer als 32 Zeichen (erzeugen mit: npm run setup).');
    }
    if (!config.livekit.apiKey || !config.livekit.apiSecret) {
        problems.push('LIVEKIT_API_KEY / LIVEKIT_API_SECRET fehlen.');
    }
    for (const url of [config.baseUrl, config.livekit.url, config.livekit.publicUrl]) {
        try {
            new URL(url);
        } catch {
            problems.push(`Ungültige Adresse in der Konfiguration: ${url}`);
        }
    }
    return problems;
}

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadDotEnv, loadConfig, configProblems } from './config.js';
import { SCRYPT, hashCost } from './auth.js';
import { MeetingStore } from './store.js';
import { LiveKitService } from './livekit.js';
import { createApp } from './app.js';
import { MeetingScheduler } from './scheduler.js';
import { createLogger, writeUrgent } from './logger.js';
import { versionText } from './version.js';

loadDotEnv();
const config = loadConfig();
const log = createLogger();

// Fehlende Einstellungen sofort melden statt mit unsicheren Standardwerten zu starten
const problems = configProblems(config);
if (problems.length) {
    console.error('Meet kann nicht starten:\n' + problems.map((problem) => `  - ${problem}`).join('\n'));
    process.exit(1);
}

// Ein Hash aus einer älteren .env gilt weiter, ist aber leichter zu knacken: nur hinweisen
const cost = hashCost(config.adminPasswordHash);
if (cost < SCRYPT.N) {
    log.warn(`ADMIN_PASSWORD_HASH ist mit dem Aufwand N=${cost || '?'} gerechnet, üblich ist N=${SCRYPT.N}. Ein neues Hash für dasselbe Passwort erzeugt: npm run hash-password`);
}

// Was nirgends abgefangen wird, gehört ins Protokoll. Ein Fehler, der den Prozess
// beschädigt haben könnte, beendet ihn; Docker startet ihn dann neu, und die
// Teilnehmer verbinden sich von selbst wieder. Eine vergessene Ablehnung dagegen
// darf kein laufendes Meeting zerreißen.
process.on('uncaughtException', (error) => {
    writeUrgent(fs.writeSync.bind(fs, 2), 'FEHLER', ['Absturz: nicht abgefangener Fehler, Meet wird beendet', error]);
    process.exit(1);
});
process.on('unhandledRejection', (reason) => {
    log.error('Nicht verarbeiteter Fehler in einer Hintergrund-Aufgabe:', reason);
});

fs.mkdirSync(config.dataDir, { recursive: true });
const store = new MeetingStore(path.join(config.dataDir, 'meetings.json')).load();
const livekit = new LiveKitService({ ...config.livekit, maxParticipants: config.maxParticipants, limits: config.limits });
const app = createApp({ config, store, livekit, log });
const scheduler = new MeetingScheduler({ store, livekit, log }).start();

const server = http.createServer(app);
server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') log.error(`Port ${config.port} ist bereits belegt. Läuft Meet schon?`);
    else log.error('Meet konnte nicht starten:', error);
    process.exit(1);
});
server.listen(config.port, config.bind, () => {
    log.info(`Meet ${versionText()} läuft auf ${config.baseUrl} (Port ${config.port})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        scheduler.stop();
        server.close(() => process.exit(0));
        // Offene Verbindungen dürfen das Herunterfahren nicht blockieren
        setTimeout(() => process.exit(0), 5000).unref();
    });
}

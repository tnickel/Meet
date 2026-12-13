import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { devConfig, ensureBinary, livekitBinary } from './livekit-local.js';
import { watchParent } from './parent-watch.js';
import { rootDir } from '../server/config.js';

// Startet für das lokale Testen beides zusammen: den LiveKit-Testserver und die
// Meet-Anwendung unter http://localhost:3005. Beenden mit Strg+C. Aufruf: npm run dev
//
// Beide Dienste laufen über scripts/run-attached.js und enden mit diesem Skript.

const runAttached = fileURLToPath(new URL('./run-attached.js', import.meta.url));
const serverEntry = fileURLToPath(new URL('../server/index.js', import.meta.url));

// Über den letzten Kanal (ipc) bekommen die Dienste mit, wenn dieses Skript endet
const start = (command, args) =>
    spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], cwd: rootDir });

const children = [];
const stopAll = () => {
    for (const child of children) child.kill();
};

// Beendet sich npm oder das Terminal darunter, laufen die Dienste nicht weiter
watchParent(() => {
    stopAll();
    process.exit(0);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        stopAll();
        setTimeout(() => process.exit(0), 500).unref();
    });
}
process.on('uncaughtException', (error) => {
    console.error(error);
    stopAll();
    process.exit(1);
});

const binary = await ensureBinary();
children.push(start(process.execPath, [runAttached, binary, '--config', devConfig]));
children.push(start(process.execPath, [runAttached, process.execPath, serverEntry]));

// Stürzt ein Dienst ab, soll nicht der andere allein weiterlaufen
for (const child of children) {
    child.on('exit', (code) => {
        stopAll();
        process.exit(code ?? 0);
    });
}

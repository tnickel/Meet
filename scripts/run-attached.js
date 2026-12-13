import { spawn } from 'node:child_process';
import { watchParent } from './parent-watch.js';

// Startet ein Programm und beendet es wieder, sobald der aufrufende
// Start-skript-Prozess verschwindet. So bleiben bei einem abgebrochenen
// `npm run dev` keine Dienste übrig, die die Ports belegt halten.
// Aufruf (durch scripts/dev.js): node scripts/run-attached.js <Programm> [Argumente …]

const [command, ...args] = process.argv.slice(2);
if (!command) {
    console.error('Kein Programm angegeben.');
    process.exit(1);
}

const child = spawn(command, args, { stdio: 'inherit' });
const stop = () => {
    child.kill();
    process.exit(0);
};

// Verbindung zum Start-skript weg oder Start-skript beendet: der Elternprozess existiert nicht mehr
process.on('disconnect', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
watchParent(stop);

child.on('error', (error) => {
    console.error(`${command} konnte nicht gestartet werden:`, error.message);
    process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));

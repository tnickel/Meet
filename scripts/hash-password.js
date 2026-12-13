import fs from 'node:fs';
import { stdin, stdout } from 'node:process';
import readline from 'node:readline';
import { hashPassword, verifyPassword } from '../server/auth.js';

const MIN_LENGTH = 12;

// Liest das neue Admin-Passwort und gibt den Hash aus, der in .env bei
// ADMIN_PASSWORD_HASH eingetragen wird.
// Interaktiv bleibt die Eingabe unsichtbar. Bei umgeleiteter Eingabe stehen
// Passwort und Wiederholung in den ersten beiden Zeilen.

const interactive = Boolean(stdin.isTTY);
let done = false;

const fail = (message) => {
    done = true;
    console.error(`\n${message}`);
    process.exit(1);
};

async function readTwice() {
    if (!interactive) {
        const [password = '', confirmation = ''] = fs.readFileSync(0, 'utf8').split(/\r?\n/);
        return [password, confirmation];
    }

    const rl = readline.createInterface({ input: stdin, output: stdout, terminal: true });
    let muted = false;
    // Während der Eingabe nichts zurückgeben, damit das Passwort nicht im Fenster steht
    rl._writeToOutput = (stringToWrite) => {
        if (!muted) stdout.write(stringToWrite);
    };
    // Abbruch mit Strg+D
    rl.on('close', () => {
        if (!done) process.exit(130);
    });

    const askHidden = async (prompt) => {
        stdout.write(prompt);
        muted = true;
        const answer = await rl.question('');
        muted = false;
        stdout.write('\n');
        return answer.normalize('NFKC');
    };

    const password = await askHidden('Neues Admin-Passwort: ');
    const confirmation = await askHidden('Passwort wiederholen: ');
    rl.close();
    return [password, confirmation];
}

const [password, confirmation] = await readTwice();
if (password.length < MIN_LENGTH) fail(`Das Passwort muss mindestens ${MIN_LENGTH} Zeichen lang sein.`);
if (password !== confirmation) fail('Die Eingaben stimmen nicht überein.');

const hash = await hashPassword(password);
done = true;
console.log('\nDiese Zeile in .env bei ADMIN_PASSWORD_HASH eintragen:\n');
// Die einfachen Anführungszeichen gehören dazu: Docker Compose auf dem Server ersetzt
// sonst alles nach einem $ im Hash durch leer, und keine Anmeldung gelingt mehr.
console.log(`ADMIN_PASSWORD_HASH='${hash}'\n`);
if (!(await verifyPassword(password, hash))) fail('Der Hash konnte nicht geprüft werden. Bitte erneut versuchen.');

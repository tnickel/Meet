import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { rootDir } from '../server/config.js';
import { hashPassword } from '../server/auth.js';

// Legt .env mit zufälligen Schlüsseln für den lokalen Betrieb an.
// Eine vorhandene Datei wird nicht überschrieben.
const target = path.join(rootDir, '.env');

if (fs.existsSync(target)) {
    console.log(`${target} existiert bereits, es wurde nichts geändert.`);
    process.exit(0);
}

const password = crypto.randomBytes(9).toString('base64url');
const adminHash = await hashPassword(password);
const content = `# Meet – lokale Einstellungen (nicht ins Repository committen)
# Die Vorlage für den Server liegt in deploy/.env.server.example
PORT=3005

# Leer lassen für den lokalen Betrieb. Auf dem Server: https://meet.tnickel-ki.de
BASE_URL=
HOST=127.0.0.1
TRUST_PROXY=false

# LiveKit (muss zu livekit/dev.yaml passen)
LIVEKIT_URL=http://127.0.0.1:7880
LIVEKIT_PUBLIC_URL=ws://localhost:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=meet-local-dev-secret-meet-local-dev-secret

# Admin-Zugang. Der Hash steht in einfachen Anführungszeichen: Docker Compose ersetzt
# sonst alles nach einem $ durch leer (siehe deploy/.env.server.example)
ADMIN_USER=admin
ADMIN_PASSWORD_HASH='${adminHash}'
SESSION_SECRET=${crypto.randomBytes(48).toString('base64url')}
`;

fs.writeFileSync(target, content, { mode: 0o600 });

console.log(`\n${target} wurde angelegt.\n`);
console.log('Admin-Zugang für den lokalen Betrieb:');
console.log(`  Benutzername: admin`);
console.log(`  Passwort:     ${password}\n`);
console.log('Eigenes Passwort festlegen: npm run hash-password\n');

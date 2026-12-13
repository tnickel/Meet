import crypto from 'node:crypto';

// scrypt-Parameter für das Admin-Passwort. Die Zahlen stehen im Hash, ein Hash mit
// anderen Parametern bleibt also gültig. 131072 (2^17) ist der heute empfohlene Aufwand:
// etwa eine halbe Sekunde und 128 MiB je Versuch. Er erschwert, das Passwort aus einer
// erbeuteten .env-Datei auszurechnen. Online ist die Anmeldung zusätzlich durch
// Wartezeiten nach Fehlversuchen geschützt (lockout.js).
export const SCRYPT = { N: 2 ** 17, r: 8, p: 1, keyLength: 64, maxmem: 256 * 1024 * 1024 };

// scrypt rechnet im Hintergrund, damit der Server währenddessen erreichbar bleibt
const scrypt = (password, salt, keyLength, options) =>
    new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, keyLength, options, (error, key) => (error ? reject(error) : resolve(key)));
    });

// Erzeugt einen Passwort-Hash im Format scrypt$N$r$p$salt$hash. `cost` einzelne Werte
// aus SCRYPT, abweichend (für Tests, die sonst eine halbe Sekunde je Hash bräuchten).
export async function hashPassword(password, cost = {}) {
    const salt = crypto.randomBytes(16);
    const { N, r, p, keyLength, maxmem } = { ...SCRYPT, ...cost };
    const hash = await scrypt(password.normalize('NFKC'), salt, keyLength, { N, r, p, maxmem });
    return ['scrypt', N, r, p, salt.toString('hex'), hash.toString('hex')].join('$');
}

// Der Aufwand eines gespeicherten Hash (die Zahl N). 0, wenn er nicht lesbar ist.
export function hashCost(stored) {
    const [scheme, N] = String(stored).split('$');
    return scheme === 'scrypt' && /^\d+$/.test(N) ? Number(N) : 0;
}

// Sagt, ob ein Wert die Form eines Passwort-Hash hat (scrypt$N$r$p$salz$hash) und sich
// überhaupt prüfen lässt. Ein andrer Wert würde jede Anmeldung ablehnen. Er entsteht etwa,
// wenn der Hash in .env für Docker Compose ohne einfache Anführungszeichen steht: Compose
// ersetzt dann alles nach einem $ durch leer.
export function isPasswordHash(stored) {
    const [scheme, N, r, p, saltHex, hashHex, ...rest] = String(stored).split('$');
    return (
        scheme === 'scrypt' &&
        rest.length === 0 &&
        [N, r, p].every((value) => /^\d+$/.test(value) && Number(value) > 0) &&
        /^[0-9a-f]+$/i.test(saltHex || '') &&
        /^[0-9a-f]+$/i.test(hashHex || '')
    );
}

// Vergleicht ein Passwort mit einem gespeicherten Hash in konstanter Zeit.
// Ein kaputter Hash führt zu false statt zu einem Absturz.
export async function verifyPassword(password, stored) {
    try {
        const [scheme, N, r, p, saltHex, hashHex] = String(stored).split('$');
        if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
        const salt = Buffer.from(saltHex, 'hex');
        const expected = Buffer.from(hashHex, 'hex');
        if (expected.length === 0) return false;
        const cost = { N: Number(N), r: Number(r), p: Number(p) };
        // scrypt braucht 128 * N * r * p Bytes; auch ein Hash mit höherem Aufwand muss prüfbar sein
        const actual = await scrypt(password.normalize('NFKC'), salt, expected.length, {
            ...cost,
            maxmem: Math.max(SCRYPT.maxmem, 2 * 128 * cost.N * cost.r * cost.p),
        });
        return crypto.timingSafeEqual(actual, expected);
    } catch {
        return false;
    }
}

export function parseCookies(header) {
    const cookies = {};
    if (typeof header !== 'string') return cookies;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        const name = part.slice(0, index).trim();
        if (Object.hasOwn(cookies, name)) continue;
        try {
            cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
        } catch {
            cookies[name] = '';
        }
    }
    return cookies;
}

// Admin-Sitzungen als signierter Cookie-Wert: Ablaufzeit.Nonce.Signatur.
// Ohne Ablaufzeit in der Zukunft oder mit falscher Signatur gilt die Sitzung nicht.
export class Sessions {
    // Der Zusatz `pepper` ist zufällig und gilt nur für diesen Prozess: Jeder Prozess
    // unterschreibt anders. Nach einem Neustart (etwa einem Update) gilt deshalb keine
    // ältere Anmeldung mehr, und eine abgemeldete lebt nicht wieder auf.
    constructor({ secret, ttlSeconds, pepper = crypto.randomBytes(24).toString('hex') }) {
        this.secret = crypto.createHmac('sha256', secret).update(pepper).digest();
        this.ttlMs = ttlSeconds * 1000;
        // Abgemeldete Cookie-Werte mit ihrer Ablaufzeit; was abgelaufen ist, wird vergessen
        this.revoked = new Map();
    }

    sign(payload) {
        return crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    }

    issue(now = Date.now()) {
        const expiresAt = now + this.ttlMs;
        const nonce = crypto.randomBytes(12).toString('base64url');
        return `${expiresAt}.${nonce}.${this.sign(`${expiresAt}.${nonce}`)}`;
    }

    verify(value, now = Date.now()) {
        if (typeof value !== 'string' || value.length > 200 || this.revoked.has(value)) return false;
        // Genau drei Teile: ein angehängter Zusatz darf weder die Signatur noch eine Abmeldung umgehen
        const parts = value.split('.');
        if (parts.length !== 3) return false;
        const [expiresAt, nonce, signature] = parts;
        if (!/^\d+$/.test(expiresAt || '') || !nonce || !signature) return false;
        if (Number(expiresAt) <= now) return false;
        const given = Buffer.from(signature);
        const expected = Buffer.from(this.sign(`${expiresAt}.${nonce}`));
        return given.length === expected.length && crypto.timingSafeEqual(given, expected);
    }

    // Meldet eine Sitzung ab. Sie gilt nicht mehr, auch wenn das Cookie noch existiert.
    // Die Liste lebt nur im Speicher. Nach einem Neustart ist sie leer, aber dann gelten
    // wegen des Zusatzes im Konstruktor ohnehin keine älteren Anmeldungen mehr.
    revoke(value, now = Date.now()) {
        for (const [token, expiresAt] of this.revoked) {
            if (expiresAt <= now) this.revoked.delete(token);
        }
        if (typeof value !== 'string' || !value) return;
        const expiresAt = Number(value.split('.')[0]);
        this.revoked.set(value, Number.isFinite(expiresAt) ? expiresAt : now + this.ttlMs);
    }
}

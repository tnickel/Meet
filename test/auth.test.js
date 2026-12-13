import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { SCRYPT, hashCost, hashPassword, verifyPassword, isPasswordHash, parseCookies, Sessions } from '../server/auth.js';
import { RateLimiter, DistinctLimiter } from '../server/limiter.js';

// Der volle Aufwand kostet etwa 300 ms je Hash; nur die Tests, die ihn selbst prüfen,
// rechnen damit
const CHEAP = { N: 1024 };

describe('Passwort-Hash', () => {
    it('ist mit dem empfohlenen Aufwand gerechnet: 128 MiB je Versuch', async () => {
        assert.equal(SCRYPT.N, 2 ** 17);
        assert.equal(SCRYPT.r * SCRYPT.p, 8);
        assert.equal(128 * SCRYPT.N * SCRYPT.r * SCRYPT.p, 128 * 1024 * 1024);
        assert.ok(SCRYPT.maxmem >= 128 * SCRYPT.N * SCRYPT.r * SCRYPT.p);
    });

    it('stimmt nur mit dem gleichen Passwort überein', async () => {
        const stored = await hashPassword('Mein-geheimes-Passwort');
        assert.match(stored, /^scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
        assert.equal(await verifyPassword('Mein-geheimes-Passwort', stored), true);
        assert.equal(await verifyPassword('Mein-geheimes-Passwort2', stored), false);
        assert.equal(await verifyPassword('', stored), false);
    });

    it('ist jedes Mal anders gesalzen', async () => {
        assert.notEqual(await hashPassword('dasselbe', CHEAP), await hashPassword('dasselbe', CHEAP));
    });

    it('gleicht zusammengesetzte und zerlegte Umlaute an', async () => {
        const stored = await hashPassword('Müller', CHEAP);
        assert.equal(await verifyPassword('Mu\u0308ller', stored), true);
    });

    it('akzeptiert einen Hash mit anderen Parametern, etwa aus einer älteren .env', async () => {
        const salt = Buffer.from('ab'.repeat(16), 'hex');
        for (const N of [1024, 16384]) {
            const hash = crypto.scryptSync('passwort', salt, 64, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
            const stored = `scrypt$${N}$8$1$${salt.toString('hex')}$${hash.toString('hex')}`;
            assert.equal(await verifyPassword('passwort', stored), true, String(N));
            assert.equal(hashCost(stored), N);
        }
    });

    it('verrät den Aufwand eines gespeicherten Hash', async () => {
        assert.equal(hashCost(await hashPassword('passwort')), SCRYPT.N);
        assert.equal(hashCost(await hashPassword('passwort', { N: 16384 })), 16384);
        for (const stored of ['', undefined, 'scrypt$x$8$1$ab$cd', 'bcrypt$16384']) assert.equal(hashCost(stored), 0, String(stored));
    });

    it('übersteht kaputte Hashes ohne Absturz', async () => {
        for (const stored of ['', 'scrypt$1$2', 'abc$1$2$3$zz$yy', 'scrypt$abc$8$1$ab$cd', 'scrypt$2$8$1$ab$cd', undefined]) {
            assert.equal(await verifyPassword('passwort', stored), false, String(stored));
        }
    });

    it('erkennt, ob ein Wert die Form eines Hash hat', () => {
        for (const stored of ['scrypt$16384$8$1$ab$cd', `scrypt$131072$8$1$${'ab'.repeat(16)}$${'cd'.repeat(32)}`, 'scrypt$1024$8$1$AB$CD']) {
            assert.equal(isPasswordHash(stored), true, stored);
        }
        // Steht der Hash in .env für Docker Compose ohne einfache Anführungszeichen, wird
        // alles nach einem $ als Variable gedeutet und durch leer ersetzt
        for (const stored of [
            'scrypt1638481',
            'scrypt$16384$8$1',
            'scrypt$16384$8$1$ab',
            'scrypt$16384$8$1$ab$cd$ef',
            'scrypt$N$r$p$ab$cd',
            'scrypt$16384$r$1$ab$cd',
            'scrypt$0$8$1$ab$cd',
            'scrypt$16384$8$1$ag$cd',
            'bcrypt$16384$8$1$ab$cd',
            '',
            undefined,
        ]) {
            assert.equal(isPasswordHash(stored), false, String(stored));
        }
    });
});

describe('parseCookies', () => {
    it('liest mehrere Cookies und decodiert Werte', () => {
        assert.deepEqual(parseCookies('a=1; b=x%20y; =leer; c'), { a: '1', b: 'x y', '': 'leer' });
        assert.deepEqual(parseCookies(undefined), {});
    });

    it('nimmt bei doppelten Namen den ersten Wert', () => {
        assert.deepEqual(parseCookies('a=1; a=2'), { a: '1' });
    });

    it('erträgt kaputte Kodierung', () => {
        assert.deepEqual(parseCookies('a=%E0%A4%A'), { a: '' });
    });
});

describe('Sessions', () => {
    const secret = 's'.repeat(48);
    const make = (ttlSeconds = 3600) => new Sessions({ secret, ttlSeconds });
    const now = Date.parse('2026-12-13T14:00:00Z');
    const HOUR = 60 * 60_000;

    it('akzeptiert eine selbst ausgestellte Sitzung bis zum Ablauf', () => {
        const sessions = make();
        const value = sessions.issue(now);
        assert.equal(sessions.verify(value, now), true);
        assert.equal(sessions.verify(value, now + 3600_000 - 1), true);
        assert.equal(sessions.verify(value, now + 3600_000), false);
    });

    it('lehnt veränderte Werte und fremde Geheimnisse ab', () => {
        const value = make().issue(now);
        const [expiresAt, nonce, signature] = value.split('.');
        assert.equal(make().verify(`${expiresAt}.${nonce}.abcd`, now), false);
        assert.equal(make().verify(`${Number(expiresAt) + 1}.${nonce}.${signature}`, now), false);
        assert.equal(new Sessions({ secret: 'a'.repeat(48), ttlSeconds: 3600 }).verify(value, now), false);
        assert.equal(make().verify('kein-cookie', now), false);
        assert.equal(make().verify(`${expiresAt}.${nonce}.${signature}.zusatz`, now), false);
    });

    it('lehnt viel zu lange und nichtige Werte ab', () => {
        assert.equal(make().verify('x'.repeat(500), now), false);
        assert.equal(make().verify(undefined, now), false);
        assert.equal(make().verify(`${now + HOUR}..`, now), false);
    });

    it('gilt nach dem Abmelden nicht mehr', () => {
        const sessions = make();
        const value = sessions.issue(now);
        sessions.revoke(value, now);
        assert.equal(sessions.verify(value, now), false);
    });

    it('gilt nur in dem Prozess, der sie ausgestellt hat: Nach einem Neustart muss sich jeder neu anmelden', () => {
        const before = make();
        const value = before.issue(now);
        assert.equal(before.verify(value, now), true);

        // Ein neuer Prozess mit demselben Geheimnis, wie nach einem Update
        const after = make();
        assert.equal(after.verify(value, now), false);
        // Die eigene Sitzung des neuen Prozesses gilt, die des alten bleibt draußen
        const fresh = after.issue(now);
        assert.equal(after.verify(fresh, now), true);
        assert.equal(after.verify(value, now), false);
    });

    it('vergisst abgemeldete Sitzungen, sobald sie ohnehin abgelaufen sind', () => {
        const sessions = make(4 * 3600);
        const frueh = sessions.issue(now);
        const spaet = sessions.issue(now + 2 * HOUR);
        sessions.revoke(frueh, now);
        sessions.revoke(spaet, now);
        assert.equal(sessions.revoked.size, 2);

        // Die erste ist abgelaufen; die Liste soll mit der Zeit nicht wachsen
        sessions.revoke('', now + 4 * HOUR);
        assert.equal(sessions.revoked.size, 1);
        assert.equal(sessions.verify(spaet, now + 4 * HOUR), false);
    });

    it('lässt sich eine Abmeldung nicht mit angehängtem Zusatz umgehen', () => {
        const sessions = make();
        const value = sessions.issue(now);
        sessions.revoke(value, now);
        assert.equal(sessions.verify(value, now), false);
        assert.equal(sessions.verify(`${value}.zusatz`, now), false);
    });
});

describe('RateLimiter', () => {
    it('lässt Versuche bis zum Limit zu und danach nicht mehr', () => {
        const limiter = new RateLimiter({ windowMs: 60_000, max: 3 });
        assert.equal(limiter.hit('a', 0).allowed, true);
        assert.equal(limiter.hit('a', 1_000).allowed, true);
        assert.equal(limiter.hit('a', 2_000).allowed, true);
        const blocked = limiter.hit('a', 3_000);
        assert.equal(blocked.allowed, false);
        assert.equal(blocked.retryAfterSec, 57);
    });

    it('zählt getrennt pro Schlüssel und pro Instanz', () => {
        const joins = new RateLimiter({ windowMs: 60_000, max: 1 });
        const logins = new RateLimiter({ windowMs: 60_000, max: 1 });
        assert.equal(joins.hit('a', 0).allowed, true);
        assert.equal(joins.hit('b', 0).allowed, true);
        assert.equal(joins.hit('a', 1).allowed, false);
        // Die Anmeldung hat einen eigenen Zähler
        assert.equal(logins.hit('a', 0).allowed, true);
    });

    it('gibt den Schlüssel nach dem Zeitfenster wieder frei', () => {
        const limiter = new RateLimiter({ windowMs: 60_000, max: 1 });
        limiter.hit('a', 0);
        assert.equal(limiter.hit('a', 1_000).allowed, false);
        // Der abgelehnte Versuch zählt nicht mit
        assert.equal(limiter.hit('a', 2_000).allowed, false);
        assert.equal(limiter.hit('a', 60_001).allowed, true);
    });

    it('gibt nach und nach wieder frei', () => {
        const limiter = new RateLimiter({ windowMs: 60_000, max: 2 });
        limiter.hit('a', 0);
        limiter.hit('a', 30_000);
        assert.equal(limiter.hit('a', 40_000).allowed, false);
        assert.equal(limiter.hit('a', 60_001).allowed, true);
        assert.equal(limiter.hit('a', 60_002).allowed, false);
        assert.equal(limiter.hit('a', 90_001).allowed, true);
    });

    it('vergisst den Zähler nach reset', () => {
        const limiter = new RateLimiter({ windowMs: 60_000, max: 1 });
        limiter.hit('a', 0);
        limiter.reset('a');
        assert.equal(limiter.hit('a', 1_000).allowed, true);
    });

    it('räumt alte Schlüssel auf', () => {
        const limiter = new RateLimiter({ windowMs: 1000, max: 5 });
        limiter.hits.set('alt', [0]);
        limiter.prune(5000);
        assert.equal(limiter.hits.has('alt'), false);
    });

    it('räumt von selbst auf, sobald 5000 Schlüssel gesammelt sind', () => {
        const limiter = new RateLimiter({ windowMs: 1000, max: 5 });
        for (let i = 0; i < 5000; i += 1) limiter.hits.set(`alt-${i}`, [0]);
        assert.equal(limiter.hit('neu', 10_000).allowed, true);
        assert.equal(limiter.hits.size, 1);
    });

    it('lehnt neue Schlüssel ab, wenn der Speicher voll ist, bekannte laufen weiter', () => {
        const limiter = new RateLimiter({ windowMs: 60_000, max: 100, maxKeys: 3 });
        for (const key of ['a', 'b', 'c']) assert.equal(limiter.hit(key, 0).allowed, true);
        const fremd = limiter.hit('d', 1_000);
        assert.equal(fremd.allowed, false);
        assert.equal(fremd.retryAfterSec, 60);
        assert.equal(limiter.hits.size, 3);
        assert.equal(limiter.hit('a', 2_000).allowed, true);

        // Nach dem Zeitfenster ist wieder Platz
        assert.equal(limiter.hit('d', 60_001).allowed, true);
    });
});

describe('DistinctLimiter', () => {
    // Begrenzt, wie viele verschiedene Werte ein Schlüssel je Zeitfenster bringt, nicht wie
    // oft er fragt: Die Einstiegsseite fragt ihre Zahl alle 15 Sekunden ab, jemand, der
    // Meeting-Zahlen rät, fragt viele verschiedene
    const limiter = () => new DistinctLimiter({ windowMs: 60_000, max: 3 });

    it('lässt bis zum Limit verschiedene Werte durch, dieselben beliebig oft', () => {
        const limit = limiter();
        assert.deepEqual(limit.hit('a', '111111', 0), { allowed: true, known: false, retryAfterSec: 0 });
        assert.equal(limit.hit('a', '111111', 15_000).known, true);
        assert.equal(limit.hit('a', '222222', 20_000).known, false);
        assert.equal(limit.hit('a', '333333', 30_000).allowed, true);
        const fourth = limit.hit('a', '444444', 35_000);
        assert.equal(fourth.allowed, false);
        assert.equal(fourth.known, false);
        // Frei wird der Platz des ältesten Wertes: 111111 wurde zuletzt um 15 s gefragt
        assert.equal(fourth.retryAfterSec, 40);
        // Die bekannten laufen weiter, der abgelehnte belegt keinen Platz
        assert.equal(limit.hit('a', '222222', 40_000).known, true);
        assert.equal(limit.hit('a', '444444', 50_000).allowed, false);
        assert.equal(limit.hit('a', '444444', 75_001).allowed, true);
    });

    it('hält einen Wert so lange, wie er weitergefragt wird, und gibt ihn eine Minute nach der letzten Frage frei', () => {
        const limit = limiter();
        limit.hit('a', '111111', 0);
        for (const time of [15_000, 30_000, 45_000, 60_000, 75_000, 90_000]) assert.equal(limit.hit('a', '111111', time).known, true, String(time));
        // Nach 90 Sekunden Dauerbetrieb belegt die Zahl noch immer einen Platz
        limit.hit('a', '222222', 90_000);
        limit.hit('a', '333333', 90_000);
        assert.equal(limit.hit('a', '444444', 90_000).allowed, false);
        assert.equal(limit.hit('a', '444444', 149_999).allowed, false);
        assert.equal(limit.hit('a', '444444', 150_000).allowed, true);
    });

    it('zählt getrennt pro Schlüssel', () => {
        const limit = limiter();
        limit.hit('a', '111111', 0);
        const elsewhere = limit.hit('b', '111111', 0);
        assert.equal(elsewhere.allowed, true);
        assert.equal(elsewhere.known, false);
    });

    it('lehnt neue Schlüssel ab, wenn der Speicher voll ist, bekannte laufen weiter', () => {
        const limit = new DistinctLimiter({ windowMs: 60_000, max: 3, maxKeys: 2 });
        limit.hit('a', '111111', 0);
        limit.hit('b', '111111', 0);
        const fremd = limit.hit('c', '111111', 1_000);
        assert.equal(fremd.allowed, false);
        assert.equal(fremd.retryAfterSec, 60);
        assert.equal(limit.known.size, 2);
        assert.equal(limit.hit('a', '222222', 2_000).allowed, true);

        // Nach dem Zeitfenster ist wieder Platz
        assert.equal(limit.hit('c', '111111', 60_001).allowed, true);
    });

    it('räumt alte Schlüssel auf, auch von selbst, sobald 5000 gesammelt sind', () => {
        const limit = new DistinctLimiter({ windowMs: 1000, max: 3 });
        limit.hit('a', '111111', 0);
        limit.known.set('alt', new Map([['222222', 0]]));
        limit.prune(5000);
        assert.deepEqual([...limit.known.keys()], []);

        for (let i = 0; i < 5000; i += 1) limit.known.set(`alt-${i}`, new Map([['222222', 0]]));
        assert.equal(limit.hit('neu', '333333', 10_000).allowed, true);
        assert.deepEqual([...limit.known.keys()], ['neu']);
    });
});

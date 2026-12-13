import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Lockout, ManyAddresses } from '../server/lockout.js';
import { addressKey } from '../server/limiter.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const OPEN = { allowed: true, reason: null, waitMs: 0 };
const waiting = (seconds) => ({ allowed: false, reason: 'waiting', waitMs: seconds * SECOND });
const busy = { allowed: false, reason: 'busy', waitMs: SECOND };

describe('Wartezeit nach Fehlversuchen (Lockout)', () => {
    it('lässt drei Versuche frei und verlangt nach dem dritten Fehler eine Wartezeit', () => {
        const lock = new Lockout();
        assert.deepEqual(lock.enter('a', 0), OPEN);
        assert.deepEqual(lock.fail('a', 0), { failures: 1, waitMs: 0 });
        assert.deepEqual(lock.enter('a', SECOND), OPEN);
        assert.deepEqual(lock.fail('a', SECOND), { failures: 2, waitMs: 0 });
        assert.deepEqual(lock.enter('a', 2 * SECOND), OPEN);
        assert.deepEqual(lock.fail('a', 2 * SECOND), { failures: 3, waitMs: 30 * SECOND });
        assert.deepEqual(lock.enter('a', 2 * SECOND), waiting(30));
        assert.deepEqual(lock.enter('a', 20 * SECOND), waiting(12));
        assert.deepEqual(lock.enter('a', 32 * SECOND), OPEN);
    });

    it('zählt laufende Prüfungen mit: drei auf einmal sind zu, alles weitere wartet', () => {
        const lock = new Lockout();
        // Wer hundert Anfragen auf einmal schickt, darf nicht hundertmal raten
        for (let attempt = 0; attempt < 3; attempt += 1) assert.deepEqual(lock.enter('a', 0), OPEN);
        assert.deepEqual(lock.enter('a', 0), busy);

        // Nach dem ersten Fehler laufen noch zwei: die drei Versuche sind schon vergeben
        lock.fail('a', SECOND);
        assert.deepEqual(lock.enter('a', SECOND), busy);
        lock.fail('a', SECOND);
        assert.deepEqual(lock.enter('a', SECOND), busy);
        lock.fail('a', SECOND);
        // Der dritte Fehler: jetzt gilt die Wartezeit
        assert.deepEqual(lock.enter('a', SECOND), waiting(30));
    });

    it('verdoppelt die Wartezeit mit jedem weiteren Fehler, höchstens 15 Minuten', () => {
        const lock = new Lockout();
        let now = 0;
        const waits = [];
        for (let attempt = 0; attempt < 9; attempt += 1) {
            assert.deepEqual(lock.enter('a', now), OPEN);
            const failed = lock.fail('a', now);
            waits.push(failed.waitMs / SECOND);
            // Wer raten will, muss jede Wartezeit abwarten, ehe wieder geprüft wird
            now += failed.waitMs;
        }
        assert.deepEqual(waits, [0, 0, 30, 60, 120, 240, 480, 900, 900]);
    });

    it('gibt nach jeder Wartezeit genau einen Versuch frei, auch wenn viele gleichzeitig kommen', () => {
        const lock = new Lockout();
        for (let attempt = 0; attempt < 3; attempt += 1) lock.fail('a', 0);
        assert.deepEqual(lock.enter('a', 30 * SECOND), OPEN);
        assert.deepEqual(lock.enter('a', 30 * SECOND), busy);
        assert.equal(lock.fail('a', 30 * SECOND).waitMs, 60 * SECOND);
        assert.deepEqual(lock.enter('a', 30 * SECOND), waiting(60));
        assert.deepEqual(lock.enter('a', 90 * SECOND), OPEN);
    });

    it('vergisst die Fehler nach einer Stunde ohne neue', () => {
        const lock = new Lockout();
        let now = 0;
        // Fehler 1 bis 4: Wartezeiten 0, 0, 30 Sekunden, 1 Minute
        for (let attempt = 0; attempt < 4; attempt += 1) {
            lock.enter('a', now);
            now += lock.fail('a', now).waitMs;
        }
        // Fünfter Fehler: 2 Minuten, sechster: 4 Minuten
        lock.enter('a', now);
        assert.equal(lock.fail('a', now).waitMs, 2 * MINUTE);
        now += 2 * MINUTE;
        lock.enter('a', now);
        assert.equal(lock.fail('a', now).waitMs, 4 * MINUTE);

        // Kurz vor der Stunde ist alles noch da: Der siebte Fehler brächte 8 Minuten
        now += 59 * MINUTE;
        lock.enter('a', now);
        assert.equal(lock.fail('a', now).waitMs, 8 * MINUTE);

        // Eine Stunde später: wieder drei frei, wieder die kürzeste Wartezeit
        now += 60 * MINUTE;
        assert.deepEqual(lock.enter('a', now), OPEN);
        assert.deepEqual(lock.fail('a', now), { failures: 1, waitMs: 0 });
        assert.equal(lock.fail('a', now).failures, 2);
        lock.enter('a', now);
        assert.equal(lock.fail('a', now).waitMs, 30 * SECOND);
    });

    it('vergisst nichts, solange noch ein Versuch derselben Adresse läuft', () => {
        const lock = new Lockout();
        for (let attempt = 0; attempt < 2; attempt += 1) lock.fail('a', 0);
        // Ein langsamer Versuch, der kurz vor der Stunde zugelassen wurde …
        assert.deepEqual(lock.enter('a', 59 * MINUTE), OPEN);
        // … darf danach nicht noch einen neben sich durchlassen
        assert.deepEqual(lock.enter('a', 61 * MINUTE), busy);
        lock.fail('a', 61 * MINUTE);
        assert.deepEqual(lock.enter('a', 61 * MINUTE), waiting(30));
    });

    it('stellt nach einem Erfolg alles auf Anfang', () => {
        const lock = new Lockout();
        lock.enter('a', 0);
        lock.fail('a', 0);
        lock.enter('a', 0);
        lock.fail('a', 0);
        lock.enter('a', 0);
        lock.pass('a');
        // Danach sind wieder drei frei, und ein noch laufender Versuch stört nicht
        for (let attempt = 0; attempt < 3; attempt += 1) assert.deepEqual(lock.enter('a', 0), OPEN);
        assert.deepEqual(lock.fail('a', 0), { failures: 1, waitMs: 0 });
    });

    it('hält die Urheber getrennt', () => {
        const lock = new Lockout();
        for (let attempt = 0; attempt < 3; attempt += 1) lock.fail('a', 0);
        assert.deepEqual(lock.enter('a', 0), waiting(30));
        assert.deepEqual(lock.enter('b', 0), OPEN);
    });

    it('behält höchstens maxKeys Urheber und vergisst dann den längst nicht gesehenen', () => {
        const lock = new Lockout({ maxKeys: 2 });
        for (let attempt = 0; attempt < 3; attempt += 1) lock.fail('alt', 0);
        lock.fail('mittel', SECOND);
        lock.enter('neu', 2 * SECOND);
        assert.deepEqual([...lock.entries.keys()], ['mittel', 'neu']);
        // Vergessen heißt für den alten Urheber nur: wieder seine drei freien Versuche
        assert.deepEqual(lock.enter('alt', 2 * SECOND), OPEN);
        // Ein bekannter Urheber braucht keinen neuen Platz
        lock.fail('neu', 3 * SECOND);
        assert.equal(lock.entries.size, 2);
    });
});

describe('Raten aus vielen Adressen (ManyAddresses)', () => {
    it('pausiert für alle erst ab drei Adressen mit zusammen zehn Versuchen', () => {
        const guard = new ManyAddresses();
        // Ein Einzelner, so sehr er auch probiert
        for (let attempt = 0; attempt < 30; attempt += 1) guard.add('a', 0);
        assert.equal(guard.wait(0), 0);
        // Zwei reichen auch nicht
        for (let attempt = 0; attempt < 30; attempt += 1) guard.add('b', 0);
        assert.equal(guard.wait(0), 0);
        // Die dritte Adresse: mit ihr sind es zehn aus drei – Pause für eine Viertelstunde
        guard.add('c', 0);
        assert.equal(guard.wait(0), 15 * MINUTE);
    });

    it('endet die Pause, sobald die ältesten Versuche eine Viertelstunde alt sind', () => {
        const guard = new ManyAddresses();
        for (let attempt = 0; attempt < 5; attempt += 1) {
            guard.add('a', 0);
            guard.add('b', 0);
        }
        for (let attempt = 0; attempt < 3; attempt += 1) guard.add('c', 5 * MINUTE);

        // 13 Versuche: erst wenn vier davon zu alt sind, sind es weniger als zehn
        assert.equal(guard.wait(5 * MINUTE), 10 * MINUTE);
        assert.equal(guard.wait(14 * MINUTE), MINUTE);
        assert.equal(guard.wait(15 * MINUTE), 0);
    });

    it('vergisst alte Versuche von selbst', () => {
        const guard = new ManyAddresses();
        for (let attempt = 0; attempt < 5; attempt += 1) {
            guard.add('a', 0);
            guard.add('b', 0);
        }
        guard.add('c', 0);
        assert.equal(guard.wait(MINUTE), 14 * MINUTE);
        assert.equal(guard.wait(15 * MINUTE), 0);
        // Danach zählen nur noch neue
        guard.add('d', 20 * MINUTE);
        assert.equal(guard.wait(20 * MINUTE), 0);
    });

    it('nimmt eine erfolgreiche Anmeldung aus der Zählung, denn sie ist kein Rateversuch', () => {
        const guard = new ManyAddresses();
        for (let attempt = 0; attempt < 5; attempt += 1) {
            guard.add('a', 0);
            guard.add('b', 0);
        }
        guard.add('c', 0);
        assert.equal(guard.wait(0), 15 * MINUTE);
        guard.remove('c', 0);
        assert.equal(guard.wait(0), 0);
        // Ein Versuch, den es nicht gab, ändert nichts
        guard.remove('d', 0);
        assert.equal(guard.recent.length, 10);
    });

    it('behält auch bei einem Ansturm die Übersicht', () => {
        const guard = new ManyAddresses();
        for (let attempt = 0; attempt < 1000; attempt += 1) guard.add(`adresse-${attempt % 100}`, SECOND);
        assert.ok(guard.wait(SECOND) > 0 && guard.wait(SECOND) <= 15 * MINUTE);
        assert.ok(guard.recent.length <= 200);
    });
});

describe('Adressbereich (addressKey)', () => {
    it('lässt IPv4-Adressen, wie sie sind', () => {
        assert.equal(addressKey('203.0.113.9'), '203.0.113.9');
        assert.equal(addressKey('127.0.0.1'), '127.0.0.1');
        assert.equal(addressKey('unknown'), 'unknown');
    });

    it('zählt bei IPv6 nur den vorderen Teil der Adresse, egal wie sie abgekürzt ist', () => {
        assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2');
        assert.equal(addressKey('2001:db8:1:2::'), '2001:db8:1:2');
        assert.equal(addressKey('2001:db8:1:2::abcd'), '2001:db8:1:2');
        assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0');
        assert.equal(addressKey('::1'), '0:0:0:0');
        // Ein anderer Block ist ein anderer Urheber
        assert.notEqual(addressKey('2001:db8:1:3::1'), addressKey('2001:db8:1:2::1'));
        assert.notEqual(addressKey('2001:db9:1:2::1'), addressKey('2001:db8:1:2::1'));
    });
});

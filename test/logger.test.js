import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatTimestamp, formatLogEntry, createLogger, writeUrgent } from '../server/logger.js';

// Feste Zeitzone, damit die Zeitstempel unabhängig vom Rechner sind
process.env.TZ = 'Europe/Berlin';

describe('formatTimestamp', () => {
    it('nennt Datum, Uhrzeit mit Millisekunden und die Zone', () => {
        assert.equal(formatTimestamp(new Date('2026-12-13T14:05:06.789Z')), '2026-12-13T15:05:06.789+01:00');
        // Sommerzeit
        assert.equal(formatTimestamp(new Date('2026-07-13T12:00:00.000Z')), '2026-07-13T14:00:00.000+02:00');
    });

    it('füllt einstellige Werte auf', () => {
        assert.equal(formatTimestamp(new Date('2026-01-02T23:04:05.006Z')), '2026-01-03T00:04:05.006+01:00');
    });
});

describe('formatLogEntry', () => {
    const date = new Date('2026-12-13T14:05:06.789Z');

    it('setzt Zeitstempel, Ebene und Text in eine Zeile', () => {
        assert.equal(formatLogEntry('INFO', ['Meet läuft auf http://localhost:3005'], date), '2026-12-13T15:05:06.789+01:00 INFO    Meet läuft auf http://localhost:3005');
    });

    it('hängt den Aufrufverlauf eines Fehlers eingerückt an', () => {
        const error = new TypeError('Kaputt');
        const entry = formatLogEntry('FEHLER', ['Unerwarteter Fehler:', error], date);
        const [head, ...frames] = entry.split('\n');
        assert.match(head, /^2026-12-13T15:05:06\.789\+01:00 FEHLER  Unerwarteter Fehler: TypeError: Kaputt$/);
        assert.match(frames[0], /^ {4}at /);
        assert.equal(frames.some((frame) => frame.includes('TypeError: Kaputt')), false);
    });

    it('kommt auch ohne Aufrufverlauf aus', () => {
        const error = new Error('ohne Stack');
        error.stack = undefined;
        assert.equal(formatLogEntry('WARNUNG', ['Fehler:', error], date), '2026-12-13T15:05:06.789+01:00 WARNUNG Fehler: Error: ohne Stack');
        // Ein abgelehntes Versprechen kann jeden Wert haben
        assert.equal(formatLogEntry('FEHLER', ['Ablehnung:', 'nur Text'], date), '2026-12-13T15:05:06.789+01:00 FEHLER  Ablehnung: nur Text');
    });

    it('schreibt Objekte als JSON und schlichte Werte als Text', () => {
        assert.equal(formatLogEntry('INFO', ['Werte', { a: 1 }, 42, null, undefined], date), '2026-12-13T15:05:06.789+01:00 INFO    Werte {"a":1} 42 null undefined');
    });

    it('erträgt nicht als JSON darstellbare Objekte', () => {
        const rund = {};
        rund.selbst = rund;
        assert.match(formatLogEntry('INFO', [rund], date), /INFO    .*\[object Object\]/);
    });
});

describe('createLogger', () => {
    it('schreibt Meldungen auf die Ausgabe und Warnungen samt Fehlern auf die Fehlerausgabe', () => {
        const out = [];
        const err = [];
        const log = createLogger({
            stdout: { write: (line) => out.push(line) },
            stderr: { write: (line) => err.push(line) },
            now: () => new Date('2026-12-13T14:05:06.000Z'),
        });
        log.info('gestartet');
        log.warn('abgelehnt');
        log.error('kaputt', new RangeError('zu weit'));

        assert.deepEqual(out, ['2026-12-13T15:05:06.000+01:00 INFO    gestartet\n']);
        assert.equal(err.length, 2);
        assert.match(err[0], /WARNUNG abgelehnt\n$/);
        assert.match(err[1].split('\n')[0], /FEHLER  kaputt RangeError: zu weit$/);
    });
});

describe('writeUrgent', () => {
    it('schreibt blockierend eine einzelne vollständige Meldung', () => {
        const written = [];
        writeUrgent((text) => written.push(text), 'FEHLER', ['Absturz', new Error('kein Netz')]);
        assert.equal(written.length, 1);
        assert.match(written[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+\+\d{2}:\d{2} FEHLER  Absturz Error: kein Netz\n {4}at /);
    });
});

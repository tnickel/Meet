import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    CODE_PATTERN,
    statusOf,
    normalizeName,
    normalizeTitle,
    validateWindow,
    validateWindowChange,
    generateCode,
    adminMeeting,
} from '../server/meetings.js';

const MINUTE = 60_000;
const at = (minutes) => new Date(Date.parse('2026-12-13T14:00:00Z') + minutes * MINUTE).toISOString();
const inMs = (minutes) => Date.parse('2026-12-13T14:00:00Z') + minutes * MINUTE;

describe('statusOf', () => {
    const meeting = { code: '123456', startsAt: at(-30), endsAt: at(30) };

    it('unterscheidet geplant, aktiv und beendet nach dem Zeitraum', () => {
        assert.equal(statusOf(meeting, inMs(-31)), 'scheduled');
        assert.equal(statusOf(meeting, inMs(-30)), 'active');
        assert.equal(statusOf(meeting, inMs(0)), 'active');
        assert.equal(statusOf(meeting, inMs(29)), 'active');
        // Das Ende gehört nicht mehr zum Zeitraum
        assert.equal(statusOf(meeting, inMs(30)), 'ended');
    });

    it('lässt ein manuell beendetes Meeting auch vor dem Ende beendet bleiben', () => {
        const ended = { ...meeting, endedAt: at(-5) };
        assert.equal(statusOf(ended, inMs(0)), 'ended');
    });
});

describe('generateCode', () => {
    it('liefert eine 6-stellige Zahl mit führender Null möglich', () => {
        const code = generateCode(() => false, (min, max) => {
            assert.equal(min, 100000);
            assert.equal(max, 1000000);
            return 100000;
        });
        assert.equal(code, '100000');
        assert.match(code, CODE_PATTERN);
    });

    it('überspringt bereits vergebene Zahlen', () => {
        const taken = new Set(['234567', '345678']);
        const pool = [234567, 345678, 456789];
        const code = generateCode((candidate) => taken.has(candidate), () => pool.shift());
        assert.equal(code, '456789');
    });

    it('gibt auf, wenn keine Zahl frei ist', () => {
        assert.throws(() => generateCode(() => true), /keine freie Meeting-Zahl/i);
    });
});

describe('normalizeName', () => {
    it('kürzt Leerzeichen und begrenzt die Länge', () => {
        assert.equal(normalizeName('  Anna   Schmidt '), 'Anna Schmidt');
        assert.equal(normalizeName('a'.repeat(60)).length, 40);
    });

    it('entfernt Steuerzeichen und Richtungswechsel', () => {
        assert.equal(normalizeName('A\u0000n\u200bna\u202egfloster'), 'Annagfloster');
    });

    it('zerfällt Emojis beim Kürzen nicht', () => {
        const name = normalizeName('😀'.repeat(45));
        assert.equal([...name].length, 40);
        assert.equal(name, '😀'.repeat(40));
    });

    it('lehnt leere und ungültige Eingaben ab', () => {
        assert.equal(normalizeName('   '), null);
        assert.equal(normalizeName('\u200b'), null);
        assert.equal(normalizeName(undefined), null);
        assert.equal(normalizeName(42), null);
    });
});

describe('normalizeTitle', () => {
    it('säubert den optionalen Titel', () => {
        assert.equal(normalizeTitle('  Kundentermin   KW3 '), 'Kundentermin KW3');
        assert.equal(normalizeTitle(undefined), '');
        assert.equal(normalizeTitle('x'.repeat(100)).length, 80);
    });
});

describe('validateWindow', () => {
    const now = inMs(0);

    it('akzeptiert einen sinnvollen Zeitraum', () => {
        assert.deepEqual(validateWindow({ startsAt: at(0), endsAt: at(45) }, now), []);
        assert.deepEqual(validateWindow({ startsAt: at(-20), endsAt: at(5) }, now), []);
    });

    it('meldet fehlende oder kaputte Angaben', () => {
        assert.equal(validateWindow({}, now).length, 1);
        assert.equal(validateWindow({ startsAt: 'morgen', endsAt: at(30) }, now).length, 1);
    });

    it('lehnt Ende vor Anfang ab', () => {
        assert.deepEqual(validateWindow({ startsAt: at(30), endsAt: at(10) }, now), ['Das Ende muss nach dem Anfang liegen.']);
    });

    it('meldet mehrere Fehler gesammelt', () => {
        const errors = validateWindow({ startsAt: at(10), endsAt: at(-1) }, now);
        assert.deepEqual(errors, ['Das Ende muss nach dem Anfang liegen.', 'Das Ende muss in der Zukunft liegen.']);
    });

    it('erzwingt die Mindestdauer', () => {
        assert.match(validateWindow({ startsAt: at(0), endsAt: at(4) }, now)[0], /mindestens 5 Minuten/);
    });

    it('begrenzt die maximale Dauer', () => {
        assert.match(validateWindow({ startsAt: at(0), endsAt: at(24 * 60 + 5) }, now)[0], /höchstens 24 Stunden/);
    });

    it('lehnt ein bereits überschrittenes Ende ab', () => {
        assert.deepEqual(validateWindow({ startsAt: at(-60), endsAt: at(-1) }, now), ['Das Ende muss in der Zukunft liegen.']);
    });

    it('verlangt eine Zeitzone: ohne hinge der Zeitpunkt von der Ortszeit des Servers aus', () => {
        for (const [startsAt, endsAt] of [
            ['2026-12-13T14:00', '2026-12-13T15:00'],
            ['2026-12-13T14:00:00', '2026-12-13T15:00:00'],
            ['2026-12-13', '2026-12-13T15:00:00Z'],
            ['2026-12-13 14:00:00Z', '2026-12-13 15:00:00Z'],
        ]) {
            assert.equal(validateWindow({ startsAt, endsAt }, inMs(-120)).length, 1, `${startsAt} … ${endsAt}`);
        }
    });

    it('akzeptiert UTC und jede andere Zone', () => {
        assert.deepEqual(validateWindow({ startsAt: '2026-12-13T15:00:00.000Z', endsAt: '2026-12-13T16:00:00.000Z' }, inMs(0)), []);
        assert.deepEqual(validateWindow({ startsAt: '2026-12-13T16:00:00+01:00', endsAt: '2026-12-13T17:00:00+01:00' }, inMs(0)), []);
        assert.deepEqual(validateWindow({ startsAt: '2026-12-13T10:00:00-04:00', endsAt: '2026-12-13T11:00:00-04:00' }, inMs(0)), []);
    });
});

describe('validateWindowChange', () => {
    const now = inMs(0);
    const running = { code: '123456', startsAt: at(-20), endsAt: at(10) };
    const planned = { code: '123456', startsAt: at(30), endsAt: at(90) };
    const expired = { code: '123456', startsAt: at(-90), endsAt: at(-30) };

    it('verlängert und verkürzt ein laufendes Meeting; der Anfang bleibt, wie er war', () => {
        assert.deepEqual(validateWindowChange(running, { endsAt: at(40) }, now), []);
        assert.deepEqual(validateWindowChange(running, { endsAt: at(5) }, now), []);
        assert.deepEqual(validateWindowChange(running, { startsAt: at(-20), endsAt: at(40) }, now), []);
    });

    it('verlegt ein geplantes Meeting, ganz oder nur im Ende', () => {
        assert.deepEqual(validateWindowChange(planned, { startsAt: at(50), endsAt: at(100) }, now), []);
        assert.deepEqual(validateWindowChange(planned, { endsAt: at(95) }, now), []);
        // Anfang auf jetzt: Das Meeting beginnt sofort
        assert.deepEqual(validateWindowChange(planned, { startsAt: at(0) }, now), []);
    });

    it('öffnet ein abgelaufenes Meeting mit einem neuen Zeitraum wieder', () => {
        assert.deepEqual(validateWindowChange(expired, { startsAt: at(0), endsAt: at(30) }, now), []);
        assert.deepEqual(validateWindowChange(expired, { endsAt: at(20) }, now), []);
    });

    it('verlegt ein laufendes Meeting nicht auf später', () => {
        assert.deepEqual(validateWindowChange(running, { startsAt: at(5), endsAt: at(60) }, now), [
            'Ein laufendes Meeting lässt sich nicht auf später verlegen. Es lässt sich verlängern oder früher enden.',
        ]);
        // Auf einen früheren Zeitpunkt darf der Anfang wandern
        assert.deepEqual(validateWindowChange(running, { startsAt: at(-60), endsAt: at(10) }, now), []);
    });

    it('verlangt mindestens eine lesbare Angabe', () => {
        assert.deepEqual(validateWindowChange(running, {}, now), ['Bitte Anfang oder Ende des Meetings angeben.']);
        assert.deepEqual(validateWindowChange(running, { startsAt: undefined, endsAt: undefined }, now), ['Bitte Anfang oder Ende des Meetings angeben.']);
        for (const value of [null, 42, 'morgen', '2026-12-13T15:00:00']) {
            assert.deepEqual(validateWindowChange(running, { endsAt: value }, now), ['Bitte Anfang und Ende des Meetings angeben.'], String(value));
        }
    });

    it('misst das Ergebnis an den Regeln für Zeiträume', () => {
        assert.deepEqual(validateWindowChange(running, { endsAt: at(-20) }, now), ['Das Ende muss nach dem Anfang liegen.', 'Das Ende muss in der Zukunft liegen.']);
        assert.match(validateWindowChange(running, { endsAt: at(-19) }, now)[0], /mindestens 5 Minuten/);
        assert.match(validateWindowChange(running, { endsAt: at(24 * 60 - 20 + 5) }, now)[0], /höchstens 24 Stunden/);
        assert.deepEqual(validateWindowChange(running, { endsAt: at(-1) }, now), ['Das Ende muss in der Zukunft liegen.']);
        assert.deepEqual(validateWindowChange(planned, { endsAt: at(-1) }, now), ['Das Ende muss nach dem Anfang liegen.', 'Das Ende muss in der Zukunft liegen.']);
    });
});

describe('Meeting-Ansichten', () => {
    const meeting = {
        code: '123456',
        title: 'Interne Besprechung',
        startsAt: at(-10),
        endsAt: at(20),
        createdAt: at(-600),
    };

    it('zeigt dem Admin den Titel, Status und Link', () => {
        const view = adminMeeting(meeting, 'https://meet.example', inMs(0));
        assert.equal(view.title, 'Interne Besprechung');
        assert.equal(view.status, 'active');
        assert.equal(view.url, 'https://meet.example/123456');
    });
});

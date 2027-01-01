import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { refreshDelay, sortMeetings, visibleMeetings, meetingPath, earlyVisitorsText, chatInfoText } from '../src/client/admin-list.js';
import { REFRESH_ACTIVE_MS, REFRESH_IDLE_MS } from '../src/client/admin-list.js';
import { $, formatClock, formatDateTime, formatRemaining, icon, readStoredName, storeName, toLocalInputValue } from '../src/client/ui.js';

describe('Zeitangaben', () => {
    const at = (minutes) => new Date(Date.parse('2026-12-13T14:00:00Z') + minutes * 60_000);

    it('nennt Uhrzeit, Datum und Wochentag in der Ortszeit des Browsers', () => {
        const date = new Date(2026, 11, 13, 15, 5);
        assert.match(formatClock(date), /^\d{2}:\d{2}$/);
        assert.match(formatDateTime(date), /^(Mo|Di|Mi|Do|Fr|Sa|So)\., 13\.12\., \d{2}:\d{2} Uhr$/);
        // Datum und Uhrzeit stammen aus derselben Ortszeit
        assert.equal(formatDateTime(date).endsWith(`${formatClock(date)} Uhr`), true);
    });

    it('fasst die Restzeit in Minuten und Stunden', () => {
        assert.equal(formatRemaining(0), 'unter 1 min');
        assert.equal(formatRemaining(59_900), 'unter 1 min');
        assert.equal(formatRemaining(60_000), '1 min');
        // 89,9 Sekunden runden auf die Minute, nicht auf zwei
        assert.equal(formatRemaining(89_900), '1 min');
        assert.equal(formatRemaining(90_000), '2 min');
        assert.equal(formatRemaining(59 * 60_000), '59 min');
        assert.equal(formatRemaining(59.9 * 60_000), '1 h 00 min');
        assert.equal(formatRemaining(60 * 60_000), '1 h 00 min');
        assert.equal(formatRemaining(65 * 60_000), '1 h 05 min');
        assert.equal(formatRemaining(125 * 60_000), '2 h 05 min');
    });

    it('füllt einstellige Werte im Eingabefeld der Verwaltung auf', () => {
        assert.equal(toLocalInputValue(new Date(2026, 0, 5, 7, 8)), '2026-01-05T07:08');
        assert.equal(toLocalInputValue(new Date(2026, 11, 31, 23, 59)), '2026-12-31T23:59');
    });
});

describe('Icon', () => {
    it('liefert ein eingebettetes SVG für bekannte Namen und nichts für unbekannte', () => {
        assert.match(icon('signal'), /^<svg[^>]*aria-hidden="true">.*<\/svg>$/);
        assert.equal((icon('signal').match(/signal-bar /g) || []).length, 4, 'vier Balken');
        for (const name of ['mic', 'micOff', 'camera', 'cameraOff', 'screen', 'chat', 'leave', 'settings', 'hintergrund', 'plus', 'copy', 'check', 'logout', 'volume', 'users', 'close', 'external']) {
            assert.match(icon(name), /^<svg class="icon" viewBox="0 0 24 24"/, name);
        }
        assert.equal(icon('gibt-es-nicht'), '');
        // Keine Ansammlung von Skript: Die Icons sind fester Bestandteil
        assert.equal(/on[a-z]+="|<script/i.test(icon('mic')), false);
    });
});

describe('Name im Browser-Speicher', () => {
    it('übersteht einen gesperrten Speicher, wie im Privatmodus', () => {
        // Ohne localStorage im Node: die Zugriffe scheitern, ohne die Seite zu stoppen
        assert.equal(readStoredName(), '');
        assert.doesNotThrow(() => storeName('Anna'));
    });
});

describe('$', () => {
    it('sucht im Dokument oder im gegebenen Ast', () => {
        const root = { querySelector: (selector) => `gefunden: ${selector}` };
        assert.equal($('x', root), 'gefunden: x');
    });
});

describe('Meeting-Liste der Verwaltung', () => {
    const meeting = (code, status, startsAt, endsAt = startsAt) => ({ code, status, startsAt, endsAt });

    it('sortiert laufende, geplante und beendete Meetings', () => {
        const list = [
            meeting('5', 'ended', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z'),
            meeting('2', 'scheduled', '2026-12-14T10:00:00Z'),
            meeting('6', 'ended', '2026-12-11T10:00:00Z', '2026-12-11T11:00:00Z'),
            meeting('1', 'active', '2026-12-13T14:00:00Z'),
            meeting('3', 'scheduled', '2026-12-13T16:00:00Z'),
            meeting('4', 'active', '2026-12-13T13:00:00Z'),
        ];
        // Beendete nach dem Ende, das jüngste zuerst
        assert.deepEqual(
            sortMeetings(list).map(({ code }) => code),
            ['4', '1', '3', '2', '6', '5'],
        );
        assert.equal(list[0].code, '5', 'die ursprüngliche Liste bleibt unverändert');
        assert.deepEqual(sortMeetings([]), []);
    });

    it('lädt die Liste häufiger neu, solange etwas läuft oder bald beginnt', () => {
        const now = Date.parse('2026-12-13T14:00:00Z');
        const iso = (minutes) => new Date(now + minutes * 60_000).toISOString();
        const idle = [meeting('1', 'scheduled', iso(30)), meeting('2', 'ended', iso(-90), iso(-30))];
        assert.equal(refreshDelay(idle, now), REFRESH_IDLE_MS);
        assert.equal(refreshDelay([], now), REFRESH_IDLE_MS);
        assert.equal(refreshDelay(undefined, now), REFRESH_IDLE_MS);

        assert.equal(refreshDelay([meeting('1', 'active', iso(-10))], now), REFRESH_ACTIVE_MS);
        // Beginnt in knapp zwei Minuten
        assert.equal(refreshDelay([meeting('1', 'scheduled', iso(1.9))], now), REFRESH_ACTIVE_MS);
        assert.equal(REFRESH_ACTIVE_MS, 10_000);
        assert.equal(REFRESH_IDLE_MS, 60_000);
    });

    it('blendet mit eingeschaltetem Schalter die beendeten aus und zählt sie', () => {
        const list = [meeting('1', 'active', '2026-12-13T14:00:00Z'), meeting('2', 'ended', '2026-12-13T12:00:00Z'), meeting('3', 'scheduled', '2026-12-13T16:00:00Z'), meeting('4', 'ended', '2026-12-13T10:00:00Z')];
        assert.deepEqual(visibleMeetings(list, { hideEnded: true }), { shown: [list[0], list[2]], hidden: 2 });
    });

    it('zeigt mit ausgeschaltetem Schalter alles, auch wenn nur Beendete da sind', () => {
        const list = [meeting('1', 'ended', '2026-12-13T12:00:00Z'), meeting('2', 'ended', '2026-12-13T10:00:00Z')];
        assert.deepEqual(visibleMeetings(list, { hideEnded: false }), { shown: list, hidden: 0 });
        assert.deepEqual(visibleMeetings(list, {}), { shown: list, hidden: 0 });
        assert.deepEqual(visibleMeetings(list, { hideEnded: true }), { shown: [], hidden: 2 });
    });

    it('nimmt es mit einer leeren oder fehlenden Liste', () => {
        assert.deepEqual(visibleMeetings([], { hideEnded: true }), { shown: [], hidden: 0 });
        assert.deepEqual(visibleMeetings(undefined, { hideEnded: true }), { shown: [], hidden: 0 });
    });

    it('nennt für eine echte Meeting-Zahl den Pfad ihrer Einstiegsseite, sonst nichts', () => {
        // Das Ziel von „Meeting öffnen" und der Zahl in der Liste entsteht aus der Zahl,
        // nie aus einer Adresse, die eine Antwort enthalten könnte. So führt der Link
        // immer auf diese Seite und nirgends sonst hin
        assert.equal(meetingPath('362629'), '/362629');
        for (const code of ['', '12345', '1234567', '12a456', '12345 ', 'javascript:alert(1)', '//boese.example/123456', undefined, null, 362629]) {
            assert.equal(meetingPath(code), '', String(code));
        }
    });

    it('listet, wer vor dem Anfang versucht hat beizutreten: Namen, Zahl der Versuche, letzte Uhrzeit', () => {
        const visit = (name, attempts, lastAt) => ({ name, attempts, lastAt });
        const clock = (iso) => `${formatClock(iso)} Uhr`;
        assert.equal(earlyVisitorsText({}), '');
        assert.equal(earlyVisitorsText({ early: [], earlyTotal: 0 }), '');
        assert.equal(
            earlyVisitorsText({ early: [visit('Anna Schmidt', 1, '2026-12-13T18:55:00Z'), visit('Ben', 2, '2026-12-13T18:58:00Z')], earlyTotal: 3 }),
            `Vor Beginn versucht: Anna Schmidt (${clock('2026-12-13T18:55:00Z')}), Ben (2×, zuletzt ${clock('2026-12-13T18:58:00Z')})`,
        );
        // Mehr als zehn Namen zählt der Server nur noch: die Summe steht dann dahinter
        assert.equal(
            earlyVisitorsText({ early: [visit('Anna', 1, '2026-12-13T18:55:00Z')], earlyTotal: 12 }),
            `Vor Beginn versucht: Anna (${clock('2026-12-13T18:55:00Z')}) – insgesamt 12 Versuche`,
        );
        // Ohne Uhrzeit an einem Eintrag steht der Name ohne Uhrzeit
        assert.equal(earlyVisitorsText({ early: [{ name: 'Cara' }], earlyTotal: 1 }), 'Vor Beginn versucht: Cara');
    });
});

describe('Chat in der Liste der Verwaltung', () => {
    it('nennt Anzahl und letzten Absender', () => {
        assert.equal(chatInfoText({}), '');
        assert.equal(chatInfoText({ chatInfo: { count: 1, name: 'Kira' } }), 'Chat: 1 Nachricht, zuletzt von Kira');
        assert.match(chatInfoText({ chatInfo: { count: 3, name: 'Kira', at: '2026-12-13T18:55:00Z' } }), /^Chat: 3 Nachrichten, zuletzt von Kira, .+ Uhr$/);
    });
});

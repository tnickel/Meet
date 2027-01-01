import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chatErrorMessage, connectErrorMessage, joinErrorMessage, meetingStatusText } from '../src/client/messages.js';
import { AUTO_REJOIN_DELAY_MS, planAfterDisconnect } from '../src/client/rejoin.js';

// Feste Zeitzone, damit die Zeit im Satz unabhängig vom Rechner ist
process.env.TZ = 'Europe/Berlin';

describe('Meldungen der Einstiegsseite', () => {
    it('erklärt jeden Grund einer Ablehnung', () => {
        assert.equal(joinErrorMessage({ status: 404 }), 'Kein Meeting mit dieser Zahl gefunden.');
        assert.equal(joinErrorMessage({ status: 409, data: {} }), 'Das Meeting hat noch nicht begonnen.');
        assert.equal(
            joinErrorMessage({ status: 409, data: { startsAt: '2026-12-13T14:05:00Z' } }),
            'Das Meeting beginnt am So., 13.12., 15:05 Uhr.',
        );
        assert.equal(joinErrorMessage({ status: 410 }), 'Dieses Meeting ist beendet.');
        assert.equal(joinErrorMessage({ status: 403, data: {} }), 'Dieses Meeting ist voll.');
        assert.equal(joinErrorMessage({ status: 403, data: { error: 'Dieses Meeting ist voll (maximal 5 Personen).' } }), 'Dieses Meeting ist voll (maximal 5 Personen).');
        assert.equal(joinErrorMessage({ status: 429 }), 'Zu viele Versuche. Bitte kurz warten.');
        const locked = { error: 'Zu viele falsche Meeting-Zahlen. Bitte 5 Minuten warten.', retryAfterSec: 300 };
        assert.equal(joinErrorMessage({ status: 429, data: locked }), locked.error);
        assert.match(joinErrorMessage({ status: 503 }), /Meetingserver ist gerade nicht erreichbar/);
    });

    it('nennt den eigenen Ausfall, wenn der Server gar nicht antwortet', () => {
        assert.equal(joinErrorMessage({ status: 0 }), 'Der Server ist nicht erreichbar. Bitte die Internetverbindung prüfen.');
        assert.equal(joinErrorMessage({ status: 500 }), 'Der Beitritt ist fehlgeschlagen. Bitte erneut versuchen.');
        assert.equal(joinErrorMessage({}), 'Der Beitritt ist fehlgeschlagen. Bitte erneut versuchen.');
    });

    it('erkennt einen vollen Raum auch am Fehlertext des Meeting-Servers', () => {
        assert.equal(connectErrorMessage(new Error('max participants exceeded')), 'Dieses Meeting ist voll.');
        assert.equal(connectErrorMessage(new Error('Room is full')), 'Dieses Meeting ist voll.');
        assert.equal(
            connectErrorMessage(new Error('Could not establish PC connection')),
            'Die Verbindung zum Meeting konnte nicht aufgebaut werden. Bitte erneut versuchen.',
        );
        assert.equal(connectErrorMessage(undefined), 'Die Verbindung zum Meeting konnte nicht aufgebaut werden. Bitte erneut versuchen.');
    });
});

describe('Zustand des Meetings auf der Einstiegsseite', () => {
    it('sagt neben dem Punkt, ob man beitreten kann, wann es beginnt oder dass es beendet ist', () => {
        assert.equal(meetingStatusText({ status: 'active', startsAt: '2026-12-13T14:00:00Z', endsAt: '2026-12-13T15:00:00Z' }), 'Das Meeting ist geöffnet.');
        assert.equal(meetingStatusText({ status: 'scheduled', startsAt: '2026-12-13T14:30:00Z' }), 'Das Meeting beginnt am So., 13.12., 15:30 Uhr.');
        assert.equal(meetingStatusText({ status: 'scheduled' }), 'Das Meeting hat noch nicht begonnen.');
        assert.equal(meetingStatusText({ status: 'ended' }), 'Dieses Meeting ist beendet.');
    });

    it('sagt es auch, wenn es zur Zahl kein Meeting gibt', () => {
        assert.equal(meetingStatusText({ status: 'unknown' }), 'Kein Meeting mit dieser Zahl gefunden.');
        assert.equal(meetingStatusText(undefined), 'Kein Meeting mit dieser Zahl gefunden.');
        assert.equal(meetingStatusText({ status: 'sonstwas' }), 'Kein Meeting mit dieser Zahl gefunden.');
    });
});

describe('planAfterDisconnect', () => {
    const ROOM_DELETED = 'ROOM_DELETED';
    const OTHER = 'UNKNOWN_REASON';

    it('versucht nach einem kurzen Abriss einmal automatisch erneut beizutreten', () => {
        assert.equal(planAfterDisconnect({ reason: OTHER, roomDeleted: ROOM_DELETED, attempts: 0 }), 'retry');
        assert.equal(AUTO_REJOIN_DELAY_MS, 2000);
    });

    it('fragt beim zweiten Abriss nach, statt es endlos zu versuchen', () => {
        assert.equal(planAfterDisconnect({ reason: OTHER, roomDeleted: ROOM_DELETED, attempts: 1 }), 'ask');
        assert.equal(planAfterDisconnect({ reason: OTHER, roomDeleted: ROOM_DELETED, attempts: 3 }), 'ask');
    });

    it('gibt ein von der Verwaltung aufgelöstes Meeting als beendet aus', () => {
        assert.equal(planAfterDisconnect({ reason: ROOM_DELETED, roomDeleted: ROOM_DELETED, attempts: 0 }), 'ended');
    });
});

describe('Meldungen des Vorabchats', () => {
    it('erklärt, warum eine Nachricht nicht ankam', () => {
        assert.match(chatErrorMessage({ status: 410 }), /beendet/);
        assert.match(chatErrorMessage({ status: 429 }), /warten/);
        assert.match(chatErrorMessage({ status: 0 }), /nicht erreichbar/);
        assert.match(chatErrorMessage({ status: 500 }), /nicht gesendet/);
    });
});

// Übersetzt die Antworten des Servers in je einen Satz für die Einstiegsseite.
// Diese Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.

import { formatDateTime } from './ui.js';

// status 0: der Server war gar nicht erreichbar
export function joinErrorMessage({ status, data }) {
    switch (status) {
        case 404:
            return 'Kein Meeting mit dieser Zahl gefunden.';
        case 409:
            // Vor dem Beginn nennt der Server den Anfang (data.startsAt)
            return data?.startsAt
                ? `Das Meeting beginnt am ${formatDateTime(data.startsAt)}.`
                : 'Das Meeting hat noch nicht begonnen.';
        case 410:
            return 'Dieses Meeting ist beendet.';
        case 403:
            // „voll" oder: Die Verwaltung hat den Zutritt beendet; der Server sagt es genauer
            return data?.error || 'Dieses Meeting ist voll.';
        case 429:
            // Bei einer Sperre nach falschen Zahlen nennt der Server die Wartezeit
            return (data?.retryAfterSec && data.error) || 'Zu viele Versuche. Bitte kurz warten.';
        case 503:
            return 'Der Meetingserver ist gerade nicht erreichbar. Bitte in wenigen Sekunden erneut versuchen.';
        case 0:
            return 'Der Server ist nicht erreichbar. Bitte die Internetverbindung prüfen.';
        default:
            return 'Der Beitritt ist fehlgeschlagen. Bitte erneut versuchen.';
    }
}

// Der Satz neben dem Punkt auf der Einstiegsseite, nach dem Zustand des Meetings, wie ihn
// /api/meetings/<Zahl> meldet (status: active, scheduled, ended). unknown: zur Zahl gibt es
// kein Meeting
export function meetingStatusText(meeting) {
    switch (meeting?.status) {
        case 'active':
            return 'Das Meeting ist geöffnet.';
        case 'scheduled':
            return meeting.startsAt ? `Das Meeting beginnt am ${formatDateTime(meeting.startsAt)}.` : 'Das Meeting hat noch nicht begonnen.';
        case 'ended':
            return 'Dieses Meeting ist beendet.';
        default:
            return 'Kein Meeting mit dieser Zahl gefunden.';
    }
}

// Eine Nachricht im Chat eines permanenten Meetings ließ sich nicht speichern
export function chatErrorMessage({ status }) {
    switch (status) {
        case 404:
        case 410:
            return 'Dieses Meeting ist beendet.';
        case 429:
            return 'Zu viele Nachrichten. Bitte kurz warten.';
        case 0:
            return 'Der Server ist nicht erreichbar. Bitte die Internetverbindung prüfen.';
        default:
            return 'Die Nachricht konnte nicht gesendet werden. Bitte erneut versuchen.';
    }
}

// Die Verbindung zum Meetingserver selbst ist gescheitert (nach dem Token).
// LiveKit meldet einen vollen Raum mit einem englischen Fehlertext.
export function connectErrorMessage(error) {
    const full = /max participants|participant limit|room is full/i.test(String(error?.message));
    return full ? 'Dieses Meeting ist voll.' : 'Die Verbindung zum Meeting konnte nicht aufgebaut werden. Bitte erneut versuchen.';
}

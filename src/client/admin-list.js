// Ordnung und Aktualisierung der Meeting-Liste in der Verwaltung. Diese Datei weiß
// nichts von der Anzeige, sie lässt sich im Node testen.

import { formatClock, formatDateTime } from './ui.js';

// Solange ein Meeting läuft oder bald beginnt, wird die Liste häufiger neu geladen
export const REFRESH_ACTIVE_MS = 10 * 1000;
export const REFRESH_IDLE_MS = 60_000;
const SOON_MS = 2 * 60_000;

export function refreshDelay(meetings, now = Date.now()) {
    const busy = (meetings || []).some(
        (meeting) => meeting.status === 'active' || (meeting.status === 'scheduled' && Date.parse(meeting.startsAt) - now < SOON_MS),
    );
    return busy ? REFRESH_ACTIVE_MS : REFRESH_IDLE_MS;
}

// Laufende zuerst, danach die geplanten, zuletzt die beendeten (neueste zuerst)
const RANK = { active: 0, scheduled: 1, ended: 2 };

export function sortMeetings(meetings) {
    return [...(meetings || [])].sort((a, b) => {
        if (a.status !== b.status) return RANK[a.status] - RANK[b.status];
        const sortTime = (meeting) => Date.parse(meeting.status === 'ended' ? (meeting.endsAt ?? meeting.endedAt) : meeting.startsAt);
        const order = a.status === 'ended' ? -1 : 1;
        return order * (sortTime(a) - sortTime(b));
    });
}

// Die Liste je nach Einstellung: Mit hideEnded bleiben beendete Meetings unberücksichtigt.
// shown steht in der Reihenfolge der Eingabe (sortMeetings ordnet sie), hidden zählt die
// Ausgeblendeten
export function visibleMeetings(meetings, { hideEnded = false } = {}) {
    const all = meetings || [];
    const open = all.filter((meeting) => meeting.status !== 'ended');
    return { shown: hideEnded ? open : [...all], hidden: hideEnded ? all.length - open.length : 0 };
}

// Das Ziel der Links, die ein Meeting öffnen: „Meeting öffnen" nach dem Anlegen und die
// Zahl in der Liste. Nur eine echte Meeting-Zahl ergibt einen Pfad, sonst nichts. Die
// Adresse steht nie in einer Antwort des Servers, der Link führt so immer auf dieser
// Seite zur Einstiegsseite der Zahl
export function meetingPath(code) {
    return typeof code === 'string' && /^(?:\d{6}|\d{8})$/.test(code) ? `/${code}` : '';
}

// Was im gespeicherten Chat eines permanenten Meetings steht, als Satz für die Liste der
// Verwaltung (chatInfo vom Server). Ohne Nachrichten bleibt der Text leer
export function chatInfoText(meeting) {
    const info = meeting?.chatInfo;
    if (!info?.count) return '';
    const when = Number.isFinite(Date.parse(info.at)) ? `, ${formatDateTime(info.at)}` : '';
    return `Chat: ${info.count} ${info.count === 1 ? 'Nachricht' : 'Nachrichten'}, zuletzt von ${info.name}${when}`;
}

// Wer vor dem Anfang versucht hat beizutreten, als Satz für die Liste der Verwaltung: die
// Namen in der Reihenfolge ihres ersten Versuchs, jeder mit der Zahl der Versuche und der
// Uhrzeit des letzten. Mehr als zehn Namen zählt der Server nur noch (recordEarlyVisit in
// server/meetings.js); dann steht dahinter, wie viele Versuche es waren. Hat es niemand
// versucht, bleibt der Text leer
export function earlyVisitorsText(meeting) {
    const visits = Array.isArray(meeting?.early) ? meeting.early : [];
    if (!visits.length) return '';
    const named = (visit) => {
        const attempts = Number.isInteger(visit.attempts) && visit.attempts > 1 ? `${visit.attempts}×, zuletzt ` : '';
        return Number.isFinite(Date.parse(visit.lastAt)) ? `${visit.name} (${attempts}${formatClock(visit.lastAt)} Uhr)` : String(visit.name);
    };
    const shown = visits.reduce((sum, visit) => sum + (Number(visit.attempts) || 1), 0);
    const total = Number(meeting.earlyTotal) || 0;
    return `Vor Beginn versucht: ${visits.map(named).join(', ')}${total > shown ? ` – insgesamt ${total} Versuche` : ''}`;
}

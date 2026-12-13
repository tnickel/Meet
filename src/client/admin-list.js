// Ordnung und Aktualisierung der Meeting-Liste in der Verwaltung. Diese Datei weiß
// nichts von der Anzeige, sie lässt sich im Node testen.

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
        const sortTime = (meeting) => Date.parse(meeting.status === 'ended' ? meeting.endsAt : meeting.startsAt);
        const order = a.status === 'ended' ? -1 : 1;
        return order * (sortTime(a) - sortTime(b));
    });
}

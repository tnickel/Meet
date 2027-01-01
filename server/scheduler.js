import { limits } from './config.js';
import { statusOf } from './meetings.js';

// Schließt Meetings, deren Zeit abgelaufen ist, sobald niemand mehr drin ist. Sitzt noch
// jemand im Raum, läuft das Meeting weiter (Feld overtime, siehe statusOf). Was die
// Verwaltung beendet hat, wird sofort geschlossen: LiveKit löscht den Raum und trennt
// damit alle. Permanente Meetings laufen nie ab, um sie kümmert sich hier niemand.
export class MeetingScheduler {
    constructor({
        store,
        livekit,
        now = () => Date.now(),
        intervalMs = 1000,
        retryMs = 10_000,
        retentionDays = limits.retentionDays,
        overtimeEmptyMs = limits.overtimeEmptySeconds * 1000,
        log = console,
    }) {
        this.store = store;
        this.livekit = livekit;
        this.now = now;
        this.intervalMs = intervalMs;
        this.retryMs = retryMs;
        this.retentionMs = retentionDays * 24 * 60 * 60 * 1000;
        this.log = log;
        this.overtimeEmptyMs = overtimeEmptyMs;
        this.failedAt = new Map();
        // Seit wann ein Meeting nach abgelaufener Zeit leer ist
        this.emptySince = new Map();
        this.nextCleanup = 0;
        this.timer = null;
        this.running = null;
    }

    start() {
        this.timer = setInterval(() => this.scheduleTick(), this.intervalMs);
        this.timer.unref?.();
        this.scheduleTick();
        return this;
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        return this.running;
    }

    // Läuft nie doppelt, auch wenn ein Aufruf länger dauert als das Intervall
    scheduleTick() {
        if (this.running) return this.running;
        this.running = this.tick()
            .catch((err) => this.log.error('Beenden fälliger Meetings fehlgeschlagen:', err))
            .finally(() => {
                this.running = null;
            });
        return this.running;
    }

    async tick() {
        const now = this.now();
        if (now >= this.nextCleanup) {
            this.removeExpired(now);
            this.nextCleanup = now + 24 * 60 * 60 * 1000;
        }

        const due = this.store
            .all()
            .filter((meeting) => this.isDue(meeting, now));

        for (const meeting of due) {
            // Nach einem Fehler (z. B. LiveKit nicht erreichbar) erst nach einer Pause erneut
            if (now - (this.failedAt.get(meeting.code) || 0) < this.retryMs) continue;
            try {
                if (await this.keepsRunning(meeting.code, now)) continue;
                await this.livekit.deleteRoom(meeting.code);
                // Der gespeicherte Chat geht mit dem Meeting
                this.store.update(meeting.code, { closedAt: new Date(now).toISOString(), overtime: undefined, chat: undefined });
                this.emptySince.delete(meeting.code);
                this.failedAt.delete(meeting.code);
            } catch (err) {
                this.failedAt.set(meeting.code, now);
                this.log.error(`Raum ${meeting.code} konnte nicht beendet werden:`, err);
            }
        }
    }

    // Zu schließen, sobald niemand mehr drin ist: noch offen, aber beendet oder über der Zeit
    isDue(meeting, now) {
        return !meeting.closedAt && (Boolean(meeting.overtime) || statusOf(meeting, now) === 'ended');
    }

    // Läuft das fällige Meeting weiter? Ja, solange noch jemand drin ist, und danach noch
    // eine kurze Frist (overtimeEmptyMs). Was die Verwaltung beendet hat, läuft nie weiter
    async keepsRunning(code, now) {
        if (this.store.get(code)?.endedAt) return false;
        const participants = await this.livekit.countParticipants(code);
        // Während der Abfrage kann die Verwaltung das Meeting verlängert oder beendet haben
        const meeting = this.store.get(code);
        if (!meeting || !this.isDue(meeting, now)) return true;
        if (meeting.endedAt) return false;

        if (participants > 0) {
            this.emptySince.delete(code);
            if (!meeting.overtime) {
                this.store.update(code, { overtime: true });
                this.log.info(`Meeting ${code} läuft über das geplante Ende hinaus, es ist noch jemand drin`);
            }
            return true;
        }
        // Schon zum geplanten Ende leer: gleich schließen
        if (!meeting.overtime) return false;
        if (!this.emptySince.has(code)) this.emptySince.set(code, now);
        return now - this.emptySince.get(code) < this.overtimeEmptyMs;
    }

    // Alte Meetings brauchen weder in der Datei noch einen Platz in der Zahlenvergabe
    removeExpired(now) {
        const keepUntil = now - this.retentionMs;
        for (const meeting of this.store.all()) {
            if (statusOf(meeting, now) !== 'ended') continue;
            // Ein permanentes Meeting hat kein geplantes Ende, nur das durch die Verwaltung
            if (Date.parse(meeting.endsAt ?? meeting.endedAt) < keepUntil) this.store.remove(meeting.code);
        }
    }
}

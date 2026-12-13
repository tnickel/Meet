import { limits } from './config.js';
import { statusOf } from './meetings.js';

// Beendet Meetings, deren Zeit abgelaufen ist: LiveKit löscht den Raum und wirft
// damit alle Teilnehmer raus. Das muss der eigene Server durchsetzen, weil ein
// ablaufendes Token bereits verbundene Teilnehmer nicht trennt.
export class MeetingScheduler {
    constructor({
        store,
        livekit,
        now = () => Date.now(),
        intervalMs = 1000,
        retryMs = 10_000,
        retentionDays = limits.retentionDays,
        log = console,
    }) {
        this.store = store;
        this.livekit = livekit;
        this.now = now;
        this.intervalMs = intervalMs;
        this.retryMs = retryMs;
        this.retentionMs = retentionDays * 24 * 60 * 60 * 1000;
        this.log = log;
        this.failedAt = new Map();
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
            .filter((meeting) => !meeting.closedAt && statusOf(meeting, now) === 'ended');

        for (const meeting of due) {
            // Nach einem Fehler (z. B. LiveKit nicht erreichbar) erst nach einer Pause erneut
            if (now - (this.failedAt.get(meeting.code) || 0) < this.retryMs) continue;
            try {
                await this.livekit.deleteRoom(meeting.code);
                this.store.update(meeting.code, { closedAt: new Date(now).toISOString() });
                this.failedAt.delete(meeting.code);
            } catch (err) {
                this.failedAt.set(meeting.code, now);
                this.log.error(`Raum ${meeting.code} konnte nicht beendet werden:`, err);
            }
        }
    }

    // Alte Meetings brauchen weder in der Datei noch einen Platz in der Zahlenvergabe
    removeExpired(now) {
        const keepUntil = now - this.retentionMs;
        for (const meeting of this.store.all()) {
            if (Date.parse(meeting.endsAt) < keepUntil) this.store.remove(meeting.code);
        }
    }
}

// Einfaches Zeitfenster-Limit pro Schlüssel (z. B. IP-Adresse), nur im Speicher.
// Für einen einzelnen Server-Prozess mit wenigen Nutzern reicht das aus.

// Fasst eine Adresse zu dem Bereich zusammen, der hinter ihr steckt: Wer eine IPv6-
// Adresse hat, besitzt meist einen ganzen Block daraus und könnte jede Begrenzung
// „je Adresse" sonst durch Wechseln umgehen. Deshalb zählt bei IPv6 nur der vordere
// Teil der Adresse (die Hälfte, /64), bei IPv4 die Adresse selbst.
export function addressKey(ip) {
    if (!ip.includes(':')) return ip;
    const [head, tail = ''] = ip.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const gap = Math.max(0, 8 - left.length - right.length);
    return [...left, ...Array(gap).fill('0'), ...right].slice(0, 4).join(':');
}

export class RateLimiter {
    constructor({ windowMs, max, maxKeys = 10_000 }) {
        this.windowMs = windowMs;
        this.max = max;
        // Ab so vielen verschiedenen Schlüsseln wächst der Speicher nicht mehr: ein
        // neuer Schlüssel gilt dann als abgelehnt. So kann eine Flut von Adressen
        // (etwa aus einem IPv6-Bereich) den Speicher nicht füllen.
        this.maxKeys = maxKeys;
        this.hits = new Map();
    }

    // Zählt den Versuch mit, sofern das Limit im Zeitfenster noch nicht erreicht ist.
    // Abgelehnte Versuche zählen nicht mit, damit ein Nutzer nach einer Pause sofort
    // wieder durchkommt.
    hit(key, now = Date.now()) {
        const since = now - this.windowMs;
        const known = this.hits.has(key);
        const entries = (this.hits.get(key) || []).filter((time) => time > since);

        if (entries.length >= this.max) {
            this.hits.set(key, entries);
            const retryAfterMs = entries[0] + this.windowMs - now;
            return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
        }

        if (this.hits.size >= 5000 || (!known && this.hits.size >= this.maxKeys)) this.prune(now);
        if (!known && this.hits.size >= this.maxKeys) {
            return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(this.windowMs / 1000)) };
        }

        entries.push(now);
        this.hits.set(key, entries);
        if (this.hits.size >= 5000) this.prune(now);
        return { allowed: true, retryAfterSec: 0 };
    }

    // Sagt, ob ein weiterer Versuch noch durchginge, ohne ihn mitzuzählen
    check(key, now = Date.now()) {
        const entries = (this.hits.get(key) || []).filter((time) => time > now - this.windowMs);
        if (entries.length < this.max) return { allowed: true, retryAfterSec: 0 };
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entries[0] + this.windowMs - now) / 1000)) };
    }

    reset(key) {
        this.hits.delete(key);
    }

    // Vergisst Schlüssel, deren Zeitfenster vollständig abgelaufen ist
    prune(now = Date.now()) {
        const since = now - this.windowMs;
        for (const [key, times] of this.hits) {
            if (!times.some((time) => time > since)) this.hits.delete(key);
        }
    }
}

// Begrenzt je Schlüssel, wie viele verschiedene Werte ein Zeitfenster bringt – nicht, wie
// oft gefragt wird. Ein Wert, der schon durchging, ist so lange bekannt und kostenlos, wie
// er weitergefragt wird; bleibt eine Fensterlänge niemand bei ihm, gibt er seinen Platz
// frei. So darf die Einstiegsseite den Zustand ihres Meetings alle 15 Sekunden abfragen,
// und jemand, der Meeting-Zahlen rät, kommt über wenige verschiedene je Minute nicht hinaus.
export class DistinctLimiter {
    constructor({ windowMs, max, maxKeys = 10_000 }) {
        this.windowMs = windowMs;
        this.max = max;
        // Wie bei RateLimiter: Ab so vielen Schlüsseln nimmt der Speicher keinen neuen mehr auf
        this.maxKeys = maxKeys;
        // Schlüssel → die Werte, die durchgingen, mit dem Zeitpunkt der letzten Frage
        this.known = new Map();
    }

    // Sagt für einen Wert, ob er durchgeht (allowed) und ob er schon bekannt war (known).
    // Abgelehnte Werte belegen keinen Platz.
    hit(key, value, now = Date.now()) {
        let values = this.known.get(key);
        if (!values) {
            if (this.known.size >= 5000 || this.known.size >= this.maxKeys) this.prune(now);
            if (this.known.size >= this.maxKeys) {
                return { allowed: false, known: false, retryAfterSec: Math.max(1, Math.ceil(this.windowMs / 1000)) };
            }
            values = new Map();
            this.known.set(key, values);
        }

        const since = now - this.windowMs;
        for (const [known, time] of values) if (time <= since) values.delete(known);
        if (values.has(value)) {
            values.set(value, now);
            return { allowed: true, known: true, retryAfterSec: 0 };
        }
        if (values.size >= this.max) {
            const oldest = Math.min(...values.values());
            const retryAfterMs = oldest + this.windowMs - now;
            return { allowed: false, known: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
        }

        values.set(value, now);
        if (this.known.size >= 5000) this.prune(now);
        return { allowed: true, known: false, retryAfterSec: 0 };
    }

    // Vergisst Werte, die eine Fensterlänge nicht gefragt wurden, und Schlüssel ohne Werte
    prune(now = Date.now()) {
        const since = now - this.windowMs;
        for (const [key, values] of this.known) {
            for (const [value, time] of values) if (time <= since) values.delete(value);
            if (!values.size) this.known.delete(key);
        }
    }
}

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

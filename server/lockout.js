// Schutz vor dem Durchprobieren von Passwörtern und Meeting-Zahlen, nur im Speicher.
// Für einen einzelnen Server-Prozess mit einem Verwalter reicht das aus.

// Wartezeit nach Fehlern eines einzelnen Urhebers (einer Adresse): `free` Versuche sind
// frei; nach `free` Fehlern muss jeder weitere Versuch eine Wartezeit abwarten, und jeder
// weitere Fehler verdoppelt sie, höchstens bis `maxMs`. Während der Wartezeit wird ein
// Versuch gar nicht erst geprüft. `memoryMs` ohne Fehler (oder ein Erfolg über pass)
// stellt alles auf Anfang.
//
// Entscheidend ist, dass über die Prüfung entschieden wird, bevor sie läuft, nicht erst
// nach ihrem Ergebnis: Schickt jemand hundert Anfragen auf einmal, bekämen sonst alle
// hundert eine Prüfung, weil beim Eintreffen noch keine fehlgeschlagen ist. Laufende
// Prüfungen zählen deshalb mit.
//
// Für Meeting-Zahlen gibt es feste Stufen (`steps`, in Millisekunden) statt der
// Verdopplung, siehe wait und miss: Je `free` falsche Zahlen folgt die nächste Sperre, nach
// der letzten Stufe immer wieder diese. Dort ist die Prüfung sofort fertig, enter, fail und
// pass braucht es dafür nicht.
export class Lockout {
    constructor({ free = 3, baseMs = 30_000, maxMs = 15 * 60_000, memoryMs = 60 * 60_000, maxKeys = 10_000, steps = [] } = {}) {
        this.free = free;
        this.steps = steps;
        this.baseMs = baseMs;
        this.maxMs = maxMs;
        this.memoryMs = memoryMs;
        this.maxKeys = maxKeys;
        this.entries = new Map();
        // Wartezeit für einen Versuch, der nicht darf, weil ein anderer derselben Adresse gerade geprüft wird
        this.pendingMs = 1000;
    }

    // Darf dieser Versuch geprüft werden? Jeder zugelassene Versuch muss mit fail oder
    // pass gemeldet werden, sonst bleibt er für die Adresse als laufend stehen.
    // reason beim Ablehnen: 'waiting' (Wartezeit nach Fehlern) oder 'busy' (ein Versuch
    // derselben Adresse läuft noch); waitMs sagt jeweils, wie lange.
    enter(key, now = Date.now()) {
        const entry = this.entryFor(key, now);
        if (entry.pending === 0 && now - entry.last >= this.memoryMs) {
            // Lange ist nichts mehr passiert: die früheren Fehler sind vergessen
            entry.failures = 0;
            entry.waitMs = 0;
            entry.lockedUntil = 0;
        }
        if (entry.lockedUntil > now) return { allowed: false, reason: 'waiting', waitMs: entry.lockedUntil - now };
        // Frei sind die Versuche, die bis zur Zahl `free` fehlen, danach je Wartezeit genau einer
        const room = entry.failures < this.free ? this.free - entry.failures : 1;
        if (entry.pending >= room) return { allowed: false, reason: 'busy', waitMs: this.pendingMs };
        entry.pending += 1;
        return { allowed: true, reason: null, waitMs: 0 };
    }

    // Meldet einen geprüften und gescheiterten Versuch. Liefert die Zahl der Fehler
    // und die Wartezeit, die ab jetzt gilt (0 = keine).
    fail(key, now = Date.now()) {
        const entry = this.entryFor(key, now);
        entry.pending = Math.max(0, entry.pending - 1);
        entry.failures += 1;
        entry.last = now;
        if (entry.failures < this.free) return { failures: entry.failures, waitMs: 0 };
        entry.waitMs = Math.min(entry.waitMs ? entry.waitMs * 2 : this.baseMs, this.maxMs);
        entry.lockedUntil = now + entry.waitMs;
        return { failures: entry.failures, waitMs: entry.waitMs };
    }

    // Meldet einen erfolgreichen Versuch: Für den Urheber ist alles vergessen
    pass(key) {
        this.entries.delete(key);
    }

    // Stufen: Restzeit der Sperre in Millisekunden, 0 heißt frei. Legt keinen Eintrag an
    wait(key, now = Date.now()) {
        const entry = this.entries.get(key);
        return entry ? Math.max(0, entry.lockedUntil - now) : 0;
    }

    // Stufen: Meldet einen falschen Wert. Derselbe Wert zählt nur einmal, er verrät ja
    // nichts Neues (die Einstiegsseite fragt ihre Zahl alle 15 Sekunden ab). Liefert die
    // Sperre, die ab jetzt gilt (waitMs, 0 = keine), und die wievielte es ist (stage).
    // Ein richtiger Wert löscht nichts: Sonst könnte ein Rater mit einer Zahl, die er
    // kennt, seine Fehler immer wieder zurücksetzen. Vergessen wird erst, wenn `memoryMs`
    // nach dem letzten Fehler und dem Ende der letzten Sperre nichts war.
    miss(key, value, now = Date.now()) {
        let entry = this.entryFor(key, now);
        if (now - Math.max(entry.last, entry.lockedUntil) >= this.memoryMs) {
            this.entries.delete(key);
            entry = this.entryFor(key, now);
        }
        if (entry.values.has(value)) return { waitMs: 0, stage: entry.stage };
        entry.values.add(value);
        entry.failures += 1;
        entry.last = now;
        if (entry.failures < this.free) return { waitMs: 0, stage: entry.stage };
        entry.failures = 0;
        entry.waitMs = this.steps[Math.min(entry.stage, this.steps.length - 1)];
        entry.stage += 1;
        entry.lockedUntil = now + entry.waitMs;
        return { waitMs: entry.waitMs, stage: entry.stage };
    }

    // Der Eintrag eines Urhebers, neu angelegt, wenn es ihn noch nicht gibt
    entryFor(key, now) {
        const known = this.entries.get(key);
        if (known) return known;

        // Sehr viele verschiedene Adressen: der längst nicht gesehene Eintrag weicht.
        // Für den heißt vergessen nur, dass er wieder seine freien Versuche hat.
        if (this.entries.size >= this.maxKeys) {
            let oldest = null;
            for (const [other, record] of this.entries) {
                if (oldest === null || record.last < this.entries.get(oldest).last) oldest = other;
            }
            this.entries.delete(oldest);
        }
        const entry = { failures: 0, pending: 0, waitMs: 0, lockedUntil: 0, last: now, stage: 0, values: new Set() };
        this.entries.set(key, entry);
        return entry;
    }
}

// Erkennt Raten aus vielen Richtungen zugleich: Die Wartezeit je Adresse nützt nichts,
// wer seine Adresse wechselt. Merkt sich die zugelassenen Versuche mit ihrem Urheber
// und verlangt eine Pause für alle, sobald in `windowMs` aus `addresses` verschiedenen
// Urhebern zusammen `total` Versuche zugelassen wurden. Ein Einzelner kann das nie
// auslösen. Erfolgreiche Anmeldungen werden mit remove aus der Zählung genommen.
export class ManyAddresses {
    constructor({ addresses = 3, total = 10, windowMs = 15 * 60_000, maxEntries = 200 } = {}) {
        this.addresses = addresses;
        this.total = total;
        this.windowMs = windowMs;
        this.maxEntries = maxEntries;
        this.recent = [];
    }

    add(key, now = Date.now()) {
        this.recent.push({ key, at: now });
        // Bei einem Ansturm bleibt nur das Ende: Für die Pause zählt die jüngste Zeit
        if (this.recent.length > this.maxEntries) this.recent.splice(0, this.recent.length - this.maxEntries);
    }

    // Eine erfolgreiche Anmeldung ist kein Rateversuch
    remove(key, at) {
        const index = this.recent.findIndex((entry) => entry.key === key && entry.at === at);
        if (index !== -1) this.recent.splice(index, 1);
    }

    // Restpause in Millisekunden; 0 heißt, es darf geprüft werden
    wait(now = Date.now()) {
        const entries = this.recent.filter((entry) => now - entry.at < this.windowMs);
        if (!this.matches(entries)) return 0;
        // Die Pause endet, wenn die ältesten Versuche aus dem Zeitfenster gefallen sind
        for (const entry of entries) {
            if (!this.matches(entries.filter((other) => other.at > entry.at))) {
                return Math.max(1, entry.at + this.windowMs - now);
            }
        }
        return 0;
    }

    matches(entries) {
        return entries.length >= this.total && new Set(entries.map((entry) => entry.key)).size >= this.addresses;
    }
}

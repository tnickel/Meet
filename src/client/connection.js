// Wie gut ist die Verbindung dieses Teilnehmers zum Meeting? Diese Datei weiß nichts
// von der Anzeige, sie lässt sich im Node testen.
//
// Zwei Messwerte entscheiden, dazu die Einschätzung des Meeting-Servers (LiveKit):
//   Antwortzeit   wie lange ein Paket zum Server und zurück braucht, in Millisekunden
//   Paketverlust   wie viel Prozent der Pakete nicht ankommen

// Grün bis (einschließlich), gelb bis, orange bis; darüber rot. Die Grenzen gelten
// für Videotelefonie als noch bequem (grün), merklich (gelb), störend (orange).
export const RTT_STEPS_MS = [150, 300, 600];
export const LOSS_STEPS_PERCENT = [1, 3, 8];

export const LEVELS = ['green', 'yellow', 'orange', 'red'];
const LABELS = ['gut', 'noch gut', 'eingeschränkt', 'schlecht'];
const HEADS = [
    'Verbindung gut.',
    'Verbindung noch gut.',
    'Verbindung eingeschränkt, Ton und Bild können stocken.',
    'Verbindung schlecht, mit Unterbrechungen rechnen.',
];
// Einschätzung des Meeting-Servers als Stufe: „good" hebt frühestens auf gelb,
// „poor" und „lost" meinen rot
const QUALITY_STEPS = { excellent: 0, good: 1, poor: 3, lost: 3 };

// Stufe 0 = grün … 3 = rot für einen Messwert; null, wenn nichts gemessen wurde
export function stepOf(value, steps) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const index = steps.findIndex((limit) => value <= limit);
    return index === -1 ? 3 : index;
}

// Bewertet eine Messung: Die schlechteste Einzelnote gibt die Stufe.
export function judge({ rttMs, lossPercent, quality } = {}) {
    const grades = [
        ['Antwortzeit', stepOf(rttMs, RTT_STEPS_MS)],
        ['Paketverlust', stepOf(lossPercent, LOSS_STEPS_PERCENT)],
        ['Meetingserver', QUALITY_STEPS[quality] ?? null],
    ].filter(([, grade]) => grade !== null);
    if (!grades.length) return { index: null, level: 'unknown', label: 'unbekannt', worst: null };
    const worst = grades.reduce((lead, grade) => (grade[1] > lead[1] ? grade : lead));
    return { index: worst[1], level: LEVELS[worst[1]], label: LABELS[worst[1]], worst: worst[0] };
}

const formatPercent = (value) =>
    `${value.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;

// Der Satz zur Anzeige, etwa für den Hinweis beim Daraufzeigen
export function describeConnection(view) {
    if (view.state === 'offline') return 'Verbindung unterbrochen. Es wird versucht, sie wiederherzustellen.';
    if (view.state === 'pending') return 'Die Verbindung zum Meeting wird gemessen…';
    const measured = [
        view.rttMs === null ? null : `Antwortzeit ${view.rttMs} ms`,
        view.lossPercent === null ? null : `Paketverlust ${formatPercent(view.lossPercent)}`,
    ].filter(Boolean);
    const origin =
        view.source === 'webseite'
            ? 'Geschätzt über die Webseite, weil gerade weder Ton noch Bild fließen.'
            : 'Gemessen an der Leitung für Ton und Bild.';
    return [HEADS[view.index], measured.length ? `${measured.join(', ')}.` : '', origin].filter(Boolean).join(' ');
}

// ─── Aus dem Statistikbericht des Browsers lesen ────────────────────────────

// Die Einträge eines RTCStatsReport. Der ist eine Art Map; je nach Browser mit
// values(), mit forEach() oder direkt wiederholbar.
export function listStats(report) {
    if (!report) return [];
    if (typeof report.values === 'function') return [...report.values()];
    if (typeof report.forEach === 'function') {
        const entries = [];
        report.forEach((entry) => entries.push(entry));
        return entries;
    }
    return typeof report[Symbol.iterator] === 'function' ? [...report.values()] : [];
}

const secondsToMs = (seconds) => (Number.isFinite(seconds) ? Math.max(1, seconds * 1000) : null);

// Liest Antwortzeit und Paketverlust aus einem Statistikbericht (siehe app.js, woher
// er kommt). Die Zähler im Bericht laufen seit Beginn der Verbindung; previous.totals
// vom letzten Mal ergibt den Verlust im Zeitraum dazwischen.
export function readMediaStats(report, previous = null) {
    const entries = listStats(report);
    if (!entries.length) return null;

    // Antwortzeit: am zuverlässigsten die vom Server gemeldete (remote-inbound-rtp),
    // sonst die der aktiven Kandidatenpaar-Verbindung
    const reported = entries
        .filter((entry) => entry.type === 'remote-inbound-rtp' && Number.isFinite(entry.roundTripTime))
        .map((entry) => entry.roundTripTime * 1000);
    let rttMs = reported.length ? reported.reduce((sum, value) => sum + value, 0) / reported.length : null;
    if (rttMs === null) {
        const selected = entries.find((entry) => entry.type === 'transport')?.selectedCandidatePairId;
        const pairs = entries.filter((entry) => entry.type === 'candidate-pair' && entry.state === 'succeeded');
        const pair = pairs.find((entry) => entry.id === selected) ?? pairs.sort((a, b) => (b.bytesSent ?? 0) - (a.bytesSent ?? 0))[0];
        const average = pair?.responsesReceived > 0 ? pair.totalRoundTripTime / pair.responsesReceived : pair?.currentRoundTripTime;
        rttMs = secondsToMs(average);
    }

    // Verlust in beide Richtungen: was der Server von uns verliert, und was wir von
    // anderen verlieren, jeweils bezogen auf alles Gesendete im selben Zeitraum
    const totals = { lost: 0, sent: 0 };
    for (const entry of entries) {
        if (entry.type === 'remote-inbound-rtp') totals.lost += entry.packetsLost ?? 0;
        if (entry.type === 'outbound-rtp') totals.sent += entry.packetsSent ?? 0;
        if (entry.type === 'inbound-rtp') {
            totals.lost += entry.packetsLost ?? 0;
            totals.sent += (entry.packetsReceived ?? 0) + (entry.packetsLost ?? 0);
        }
    }
    // Nach einem Neuaufbau der Verbindung beginnen die Zähler wieder bei 0
    const base = previous?.totals && previous.totals.lost <= totals.lost && previous.totals.sent <= totals.sent ? previous.totals : null;
    const lost = totals.lost - (base?.lost ?? 0);
    const sent = totals.sent - (base?.sent ?? 0);
    const lossPercent = sent > 0 ? (100 * lost) / sent : base ? 0 : null;

    return { rttMs, lossPercent, totals };
}

// ─── Glätten und veröffentlichen ───────────────────────────────────────────

// Angezeigte Antwortzeit: fein bei kleinen Werten, in Schritten bei großen, damit die
// Ziffern nicht flackern
export function roundRtt(ms) {
    if (ms === null) return null;
    const step = ms < 100 ? 1 : ms < 500 ? 5 : 10;
    return Math.max(1, Math.round(ms / step) * step);
}

export const roundLoss = (percent) => (percent === null ? null : Math.round(percent * 10) / 10);

const PENDING = Object.freeze({
    state: 'pending',
    level: 'unknown',
    label: 'wird gemessen',
    index: null,
    rttMs: null,
    lossPercent: null,
    source: null,
    worst: null,
});
const OFFLINE = Object.freeze({
    state: 'offline',
    level: 'red',
    label: 'getrennt',
    index: 3,
    rttMs: null,
    lossPercent: null,
    source: null,
    worst: null,
});

const withText = (view) => Object.freeze({ ...view, text: describeConnection(view) });

// Sammelt Messungen und glättet sie: ein einzelner Ausreißer soll nicht gleich die
// Farbe wechseln. Jede Änderung geht an onChange mit dem fertigen Zustand:
//   { state: 'pending' | 'online' | 'offline', level, label, index, rttMs, lossPercent, source, text }
export function createConnectionMonitor({ onChange = () => {}, smoothing = 0.35 } = {}) {
    // Anteil der neuen Messung am geglätteten Wert (0 … 1)
    let average = { rtt: null, loss: null };
    let source = null;
    let current = withText(PENDING);

    const emit = (view) => {
        current = view;
        onChange(view);
    };

    return {
        get current() {
            return current;
        },
        // source: 'medien' (gemessen an Ton und Bild) oder 'webseite' (Schätzung).
        // Fehlende Werte (null) lassen den bisherigen geglätteten Wert stehen.
        sample({ rttMs, lossPercent, quality, source: nextSource = 'medien' } = {}) {
            if (nextSource !== source) {
                // Andere Quelle, andere Werte: nicht vermischen
                source = nextSource;
                average = { rtt: null, loss: null };
            }
            if (typeof rttMs === 'number' && Number.isFinite(rttMs)) {
                average.rtt = average.rtt === null ? rttMs : average.rtt + smoothing * (rttMs - average.rtt);
            }
            if (typeof lossPercent === 'number' && Number.isFinite(lossPercent)) {
                average.loss = average.loss === null ? lossPercent : average.loss + smoothing * (lossPercent - average.loss);
            }
            const view = {
                state: 'online',
                source,
                rttMs: roundRtt(average.rtt),
                lossPercent: roundLoss(average.loss),
                ...judge({ rttMs: average.rtt, lossPercent: average.loss, quality }),
            };
            emit(withText(view));
        },
        // Die Verbindung steht nicht: rot, ohne Zahl
        offline() {
            emit(withText(OFFLINE));
        },
        // Vor einem neuen Beitritt wieder von vorn
        reset() {
            average = { rtt: null, loss: null };
            source = null;
            emit(withText(PENDING));
        },
    };
}

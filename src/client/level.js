// Aussteuerung des Mikrofons für die Anzeige im Gerätefenster. Diese Datei weiß nichts
// von der Anzeige, sie lässt sich im Node testen.

// Stärke eines Tons in Dezibel, aus dem Mittelwert der Quadrate seiner letzten Samples
// (RMS). Voller Ausschlag ergibt 0 dB, die Hälfte −6 dB, Stille −100.
export function decibels(samples) {
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}

// Die Skala der Anzeige: ganz unten und ganz oben. Leiser als −60 dB ist in einem
// Zimmer nur Rauschen, lauter als −6 dB nimmt kaum ein Mikrofon auf
export const FLOOR_DB = -60;
export const CEILING_DB = -6;
// Ab dieser Stärke nimmt das Mikrofon etwas auf: Zimmerluftrauschen liegt darunter,
// Sprechen darüber
export const PICK_UP_DB = -40;

// Anteil der Anzeige von 0 (unten) bis 1 (oben)
export const meterShare = (db) => Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));

// Fasst die Messungen so zusammen, dass das Auge folgen kann: Die Anzeige hält eine
// Spitze kurz fest (holdMs), und das Urteil „nimmt auf" steht über die Pausen zwischen
// Wörtern hinweg (loudMs).
export function createLevelMeter({ holdMs = 600, loudMs = 1200, now = Date.now } = {}) {
    let peak = -100;
    let peakAt = -Infinity;
    let loudAt = -Infinity;
    return {
        push(db, at = now()) {
            if (db >= peak || at - peakAt >= holdMs) {
                peak = db;
                peakAt = at;
            }
            if (db >= PICK_UP_DB) loudAt = at;
            return { peak, loud: at - loudAt < loudMs };
        },
        reset() {
            peak = -100;
            peakAt = -Infinity;
            loudAt = -Infinity;
        },
    };
}

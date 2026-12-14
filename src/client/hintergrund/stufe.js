// Welche Erkennung („Stufe") dieser Rechner schafft, und wann er zurückschaltet.
// Die Stufen, die stärkste zuerst:
//   modnet-gross  MODNet in voller Größe: genaue Haare und Kanten; braucht eine starke Grafikkarte
//   modnet-klein  MODNet verkleinert: halber Aufwand, etwas weniger Detail
//   mediapipe     das kleine Modell von MediaPipe auf dem Prozessor: läuft überall, grobere Kanten
// Diese Datei weiß nichts vom Browser, sie lässt sich im Node testen.

export const STUFEN = Object.freeze([
    Object.freeze({ name: 'modnet-gross', motor: 'modnet', kurzeSeite: 512 }),
    Object.freeze({ name: 'modnet-klein', motor: 'modnet', kurzeSeite: 352 }),
    Object.freeze({ name: 'mediapipe', motor: 'mediapipe', kurzeSeite: null }),
]);

export const AUTO = 'auto';

// Ergebnis des Kurztests der Grafikkarte (GFLOP/s in dieser einen Rechenaufgabe), ab dem eine
// Stufe von Anfang an gewählt wird. Gemessen am 14.12.2026: RTX 4070 etwa 22 500 (MODNet in
// voller Größe 29 ms je Bild), kleine AMD-Einheit etwa 175 (1 100 ms). Dazwischen geschätzt;
// eine zu optimistische Wahl fängt die Anpassung zur Laufzeit auf
export const KURZTEST_GRENZE = Object.freeze({ 'modnet-gross': 10000, 'modnet-klein': 4000 });

// Erkennt ein erzwungenes Wort aus einer Einstellung; sonst 'auto'
export function parseWunsch(wert) {
    return wert === 'modnet' || wert === 'mediapipe' ? wert : AUTO;
}

// Die Stufe, mit der begonnen wird. wunsch: 'auto' (nach Messung), 'modnet' oder 'mediapipe'
// (erzwungen, auch auf einem zu langsamen Rechner; für Prüfungen und zur Fehlersuche)
export function waehleStufe({ webgpu, kurztest = 0, wunsch = AUTO } = {}) {
    if (wunsch === 'modnet') return 0;
    if (wunsch === 'mediapipe' || !webgpu) return 2;
    if (kurztest >= KURZTEST_GRENZE['modnet-gross']) return 0;
    if (kurztest >= KURZTEST_GRENZE['modnet-klein']) return 1;
    return 2;
}

// Eingangsgröße für MODNet [Breite, Höhe]: Vielfache von 32 (verlangt das Modell), die kurze
// Seite wie in der Stufe, das Seitenverhältnis vom Kamerabild (höchstens 1 zu 2: ein
// außergewöhnlich schmales Bild wird sonst gestaucht, statt dass die Rechnung ausufert).
// MODNet braucht die kurze Seite bei 512 für gutes Haar; kleinere Kameras werden darum hochgerechnet
export function modnetGroesse(breite, hoehe, stufe) {
    const quer = breite >= hoehe;
    const kurz = quer ? hoehe : breite;
    const lang = quer ? breite : hoehe;
    const kurzeSeite = stufe.kurzeSeite;
    const langeSeite = Math.min(2 * kurzeSeite, Math.max(kurzeSeite, Math.round((kurzeSeite * lang) / kurz / 32) * 32));
    return quer ? [langeSeite, kurzeSeite] : [kurzeSeite, langeSeite];
}

// Misst die Zeit des Erkennens je Bild und rät, ob zurückgeschaltet werden soll. Die ersten
// Bilder zählen nicht (beim ersten Rechennen übersetzt die Karte erst ihre Programme).
//   schwelleMs:  ab dieser mittleren Zeit gilt die Stufe als zu langsam
//   panikMs:     ein einziges so langsames Bild reicht (etwa die kleine Grafikeinheit: 1 100 ms)
//   frames:      so viele Bilder am Stück über der Schwelle, bevor zurückgeschaltet wird
export function createAnpassung({ schwelleMs = 60, panikMs = 500, frames = 10, aufwaermen = 2 } = {}) {
    let mittel = 0;
    let ueber = 0;
    let gezahlt = 0;
    const zurueck = () => {
        mittel = 0;
        ueber = 0;
    };
    return {
        // Liefert die Zahl der Stufen, um die zurückgeschaltet werden soll (0: bleiben)
        messe(ms) {
            gezahlt += 1;
            if (gezahlt <= aufwaermen) return 0;
            if (!(ms > 0)) return 0;
            mittel = mittel === 0 ? ms : 0.8 * mittel + 0.2 * ms;
            if (ms >= panikMs) {
                zurueck();
                return 2;
            }
            ueber = mittel >= schwelleMs ? ueber + 1 : 0;
            if (ueber >= frames) {
                zurueck();
                return 1;
            }
            return 0;
        },
        get mittel() {
            return mittel;
        },
        // Nach einem Wechsel von vorn
        neu() {
            zurueck();
            gezahlt = 0;
        },
    };
}

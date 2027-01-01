// Welche Erkennung („Stufe") dieser Rechner schafft, und wann er zurückschaltet.
// Die Stufen, die stärkste zuerst:
//   modnet-gross  MODNet in voller Größe: genaue Haare und Kanten; braucht eine starke Grafikkarte
//   modnet-klein  MODNet verkleinert: halber Aufwand, etwas weniger Detail
//   mediapipe-fein das große Modell von MediaPipe auf der Grafikkarte (WebGL2): saubere Umrisse,
//                 läuft auch auf kleinen Grafikeinheiten; die Regel auf den meisten Rechnern
//   mediapipe     das kleine Modell von MediaPipe auf dem Prozessor: läuft überall, grobere Kanten
// schwelleMs: braucht das Erkennen im Mittel länger je Bild, kommt eine Stufe tiefer.
// kante: Anteil der Kantenrechnung in verfeinerung.js. MODNet liefert Kanten und Haare schon
// genauer, als sie sich nachrechnen ließen (gemessen 01.01.2027), dort ist sie aus
// Diese Datei weiß nichts vom Browser, sie lässt sich im Node testen.

export const STUFEN = Object.freeze([
    Object.freeze({ name: 'modnet-gross', motor: 'modnet', kurzeSeite: 512, schwelleMs: 60, kante: 0 }),
    Object.freeze({ name: 'modnet-klein', motor: 'modnet', kurzeSeite: 352, schwelleMs: 60, kante: 0 }),
    Object.freeze({ name: 'mediapipe-fein', motor: 'mediapipe', modell: 'fein', kurzeSeite: null, schwelleMs: 45, kante: 1 }),
    Object.freeze({ name: 'mediapipe', motor: 'mediapipe', modell: 'klein', kurzeSeite: null, schwelleMs: 60, kante: 1 }),
]);

export const AUTO = 'auto';

// Die Vorgabe: Robust Video Matting, wenn die Grafikkarte es flüssig schafft, sonst kein Filter
export const STANDARD = 'standard';
// Ab wann sie das tut. kurztest (GFLOP/s, siehe unten): Darunter werden die 37 MB gar nicht erst
// geladen; die kleine AMD-Einheit (175) scheidet so aus. ms: so lange darf danach ein Bild im
// Mittel höchstens dauern, mit Platz für das Zusammensetzen sind das rund 30 Bilder je Sekunde
export const STANDARD_GRENZE = Object.freeze({ kurztest: 300, ms: 25 });

// Reicht die Grafikkarte für die Vorgabe? kurztest: null ohne brauchbare Karte; ms: erst bekannt,
// wenn Robust Video Matting darauf gemessen ist
export function reichtFuerStandard({ kurztest = null, ms = null } = {}) {
    if (!(kurztest >= STANDARD_GRENZE.kurztest)) return false;
    return ms === null || ms <= STANDARD_GRENZE.ms;
}

// Die fertigen Lösungen aus dem Netz, zum Vergleichen (index.js). Sie gehören nicht zur Leiter
// der Stufen: Wer eine wählt, bekommt sie, auch wenn sie auf diesem Rechner langsam ist
export const FERTIGE = Object.freeze(['litematte', 'rvm', 'livekit', 'twilio']);

// Ergebnis des Kurztests der Grafikkarte (GFLOP/s in dieser einen Rechenaufgabe), ab dem eine
// Stufe von Anfang an gewählt wird. Gemessen am 14.12.2026: RTX 4070 etwa 22 500 (MODNet in
// voller Größe 29 ms je Bild), kleine AMD-Einheit etwa 175 (1 100 ms). Dazwischen geschätzt;
// eine zu optimistische Wahl fängt die Anpassung zur Laufzeit auf
export const KURZTEST_GRENZE = Object.freeze({ 'modnet-gross': 10000, 'modnet-klein': 4000 });

// Erkennt einen gewählten Filter (Vorgabe: DEFAULT_STAGE in ../background.js); sonst 'auto'
export function parseWunsch(wert) {
    return wert === STANDARD || wert === 'modnet' || wert === 'mediapipe-fein' || wert === 'mediapipe' || FERTIGE.includes(wert) ? wert : AUTO;
}

// Rechnet WebGL2 auf einer echten Grafikkarte? Ohne sie bildet der Browser eine auf dem
// Prozessor nach; dort wäre das große Modell viel zu langsam. name: wie sie sich meldet
export function istEchteGrafikkarte(name) {
    return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name ?? '');
}

// Der Name der Grafikkarte, wie ihn der Nutzer kennt, aus der Meldung von WebGL, etwa
// "ANGLE (AMD, AMD Radeon(TM) Graphics (0x0000164E) Direct3D11 vs_5_0 ps_5_0, D3D11)".
// null ohne echte Karte
export function kartenName(meldung) {
    if (!meldung || !istEchteGrafikkarte(meldung)) return null;
    const teil = /^ANGLE \([^,]+, (.+)\)$/.exec(meldung)?.[1] ?? meldung;
    return teil.replace(/^ANGLE Metal Renderer: /, '').split(/ \(0x| Direct3D|, |\/PCIe/)[0].trim().slice(0, 60) || null;
}

// Die Stufe, mit der begonnen wird. webgl: eine echte Grafikkarte für WebGL2 ist da.
// wunsch: 'auto' (nach Messung), 'modnet', 'mediapipe-fein' oder 'mediapipe' (erzwungen, auch
// auf einem zu langsamen Rechner; für Prüfungen und zur Fehlersuche)
export function waehleStufe({ webgpu, webgl = false, kurztest = 0, wunsch = AUTO } = {}) {
    if (wunsch === 'modnet') return 0;
    if (wunsch === 'mediapipe-fein') return 2;
    if (wunsch === 'mediapipe') return 3;
    if (webgpu && kurztest >= KURZTEST_GRENZE['modnet-gross']) return 0;
    if (webgpu && kurztest >= KURZTEST_GRENZE['modnet-klein']) return 1;
    return webgl ? 2 : 3;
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

// Übersetzt die Regler der Feineinstellung (TUNING in background.js) in die Werte der
// Nachbearbeitung (verfeinern in verfeinerung.js). bogen: die Schwellen des Motors, darunter
// sicher Hintergrund, darüber sicher Person
export function reglerWerte({ halten, bewegung, person, rand, kante }, bogen = [0, 1]) {
    // „Im Zweifel zur Person": -1 bis 1, in der Mitte gelten die Schwellen des Motors
    const zurPerson = person / 50 - 1;
    const von = zurPerson > 0 ? bogen[0] * (1 - 0.6 * zurPerson) : bogen[0] - 0.3 * zurPerson;
    const bis = zurPerson > 0 ? bogen[1] - 0.55 * zurPerson * (bogen[1] - bogen[0]) : Math.min(1, bogen[1] - 0.3 * zurPerson);
    return {
        bogen: [von, Math.max(von + 0.1, bis)],
        halten: halten / 100,
        // 0: erst ab 10 von 255 Farbstufen, 50: ab 2,5, 100: ab 0,6
        reaktion: 0.04 * 0.25 ** (bewegung / 50),
        schutz: zurPerson > 0 ? 0.85 + 0.15 * zurPerson : 0.85 * (1 + zurPerson),
        zugabe: rand,
        weichheit: Math.max(0.04, kante / 200),
    };
}

// Überbrückt Aussetzer: Ein Mensch verschwindet nicht von einem Bild zum nächsten. Fällt die
// erkannte Fläche plötzlich unter den Anteil der vorigen, irrt sich das Modell; dann gilt dessen
// letztes gutes Ergebnis weiter, höchstens für so viele Bilder. Wer wirklich geht, ist danach weg
export function createUeberbrueckung({ anteil = 0.5 } = {}) {
    let gutes = null;
    let flaeche = 0;
    let ausgesetzt = 0;
    return {
        // roh: { werte, breite, hoehe, bereich, … } vom Motor. Liefert, was gelten soll
        pruefe(roh, hoechstens = 20) {
            let summe = 0;
            // Jeder dritte Wert genügt für eine Fläche
            for (let i = 0; i < roh.werte.length; i += 3) summe += roh.werte[i];
            const [, , b, h] = roh.bereich ?? [0, 0, 1, 1];
            const jetzt = (summe / Math.max(1, Math.ceil(roh.werte.length / 3))) * b * h;
            if (gutes && jetzt < anteil * flaeche && ausgesetzt < hoechstens) {
                ausgesetzt += 1;
                return { ...gutes, dauerMs: roh.dauerMs };
            }
            gutes = roh;
            flaeche = jetzt;
            ausgesetzt = 0;
            return roh;
        },
        get ausgesetzt() {
            return ausgesetzt;
        },
        neu() {
            gutes = null;
            ausgesetzt = 0;
        },
    };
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

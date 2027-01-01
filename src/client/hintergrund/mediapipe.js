// Erkennung der Person mit MediaPipe. Zwei Modelle, beide Apache-2.0:
//   fein   selfie_multiclass (16 MB) auf der Grafikkarte über WebGL2: erkennt Haare, Haut und
//          Kleidung einzeln, saubere Umrisse; läuft auch auf einer kleinen Grafikeinheit
//   klein  selfie_segmenter (250 KB) auf dem Prozessor: läuft auf jedem Rechner, grober
// Beide rechnen mit nur 256 × 256 Pixeln. Darum bekommen sie nicht das ganze Kamerabild,
// sondern den Ausschnitt um die Person: Sie füllt dann die 256 Pixel, die Umrisse werden
// genauer, und was weit weg im Raum steht, kann nicht mehr irrtümlich als Person gelten.

import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

export const VISION_ORDNER = '/hintergrund/wasm';
// bogen: Werte des Modells darunter sind sicher Hintergrund, darüber sicher Person. Das feine
// Modell gibt auch für reinen Hintergrund rund 0,1 aus; ungekürzt schimmerte der Raum durch
export const MODELLE = Object.freeze({
    fein: Object.freeze({ url: '/hintergrund/selfie_multiclass.tflite', delegate: 'GPU', bogen: Object.freeze([0.15, 0.85]) }),
    klein: Object.freeze({ url: '/hintergrund/selfie_segmenter.tflite', delegate: 'CPU', bogen: Object.freeze([0.1, 0.9]) }),
});
// Kantenlänge des Bilds für das Modell
const KANTE = 256;
// Nach so vielen Bildern wird zusätzlich das ganze Bild angesehen: Ist jemand dazugekommen?
const RUNDBLICK_NACH = 20;
export const GANZES_BILD = Object.freeze([0, 0, 1, 1]);

// Entfernt Flecken: zusammenhängende Flächen, die kleiner sind als ein Fünfzigstel der größten,
// gehören nicht zur Person (ein Bild an der Wand, ein Stuhl). Ändert werte. Reine Rechnung
export function saeubern(werte, breite, hoehe, { schwelle = 0.3, anteil = 0.02 } = {}) {
    const nummern = new Int32Array(werte.length);
    const groessen = [0];
    const stapel = new Int32Array(werte.length);
    for (let start = 0; start < werte.length; start += 1) {
        if (nummern[start] || !(werte[start] > schwelle)) continue;
        const nummer = groessen.length;
        let hoch = 1;
        let groesse = 0;
        stapel[0] = start;
        nummern[start] = nummer;
        const dazu = (ort) => {
            if (nummern[ort] || !(werte[ort] > schwelle)) return;
            nummern[ort] = nummer;
            stapel[hoch] = ort;
            hoch += 1;
        };
        while (hoch > 0) {
            hoch -= 1;
            const ort = stapel[hoch];
            const x = ort % breite;
            groesse += 1;
            if (x > 0) dazu(ort - 1);
            if (x < breite - 1) dazu(ort + 1);
            if (ort >= breite) dazu(ort - breite);
            if (ort < breite * (hoehe - 1)) dazu(ort + breite);
        }
        groessen.push(groesse);
    }
    const mindestens = anteil * groessen.reduce((a, b) => Math.max(a, b), 0);
    for (let i = 0; i < werte.length; i += 1) if (nummern[i] && groessen[nummern[i]] < mindestens) werte[i] = 0;
    return werte;
}

// Der Kasten um die Person [links, oben, rechts, unten] in Anteilen des ganzen Bilds; null, wenn
// keine da ist. bereich: der Ausschnitt [x, y, Breite, Höhe], für den die Werte gelten
export function personenKasten(werte, breite, hoehe, bereich = GANZES_BILD) {
    let [links, oben, rechts, unten] = [breite, hoehe, -1, -1];
    for (let y = 0, i = 0; y < hoehe; y += 1) {
        for (let x = 0; x < breite; x += 1, i += 1) {
            if (!(werte[i] > 0.5)) continue;
            if (x < links) links = x;
            if (x > rechts) rechts = x;
            if (y < oben) oben = y;
            unten = y;
        }
    }
    if (rechts < 0) return null;
    const [x, y, b, h] = bereich;
    return [x + (links / breite) * b, y + (oben / hoehe) * h, x + ((rechts + 1) / breite) * b, y + ((unten + 1) / hoehe) * h];
}

// Der Ausschnitt für das nächste Bild: der Kasten um die Person mit Luft ringsum (sie bewegt
// sich). Er wächst sofort und schrumpft langsam, damit die Umrisse nicht zittern. Ohne Person
// das ganze Bild
export function naechsterAusschnitt(alt, kasten, { luft = 0.15, schrumpfen = 0.1 } = {}) {
    if (!kasten) return [...GANZES_BILD];
    const [x, y, b, h] = alt;
    const altEcken = [x, y, x + b, y + h];
    const rand = [luft * Math.max(0.25, kasten[2] - kasten[0]), luft * Math.max(0.25, kasten[3] - kasten[1])];
    const ecken = kasten.map((wert, i) => {
        const aussen = i < 2 ? -1 : 1;
        // Stößt die Person an den Ausschnitt, geht sie draußen vermutlich weiter: doppelte Luft
        const stoesst = aussen * (wert - altEcken[i]) > -0.01;
        const ziel = Math.min(1, Math.max(0, wert + aussen * rand[i % 2] * (stoesst ? 2 : 1)));
        const waechst = aussen * (ziel - altEcken[i]) > 0;
        return waechst ? ziel : altEcken[i] + schrumpfen * (ziel - altEcken[i]);
    });
    return [ecken[0], ecken[1], ecken[2] - ecken[0], ecken[3] - ecken[1]];
}

// Erstellt den Motor. modell: 'fein' oder 'klein' (siehe MODELLE)
export async function createMediaPipe({ modell = 'klein' } = {}) {
    const { url, delegate, bogen } = MODELLE[modell];
    const dateien = await FilesetResolver.forVisionTasks(VISION_ORDNER);
    const segmenter = await ImageSegmenter.createFromOptions(dateien, {
        baseOptions: { modelAssetPath: url, delegate },
        // Jedes Bild für sich: der Ausschnitt wandert, und geglättet wird in verfeinerung.js
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
    });

    const blatt = new OffscreenCanvas(KANTE, KANTE);
    const kontext = blatt.getContext('2d', { willReadFrequently: delegate === 'CPU' });
    // Beim starken Verkleinern sonst Treppen, aus denen das Modell falsche Umrisse macht
    kontext.imageSmoothingQuality = 'medium';
    let ausschnitt = [...GANZES_BILD];
    let bildGroesse = '';
    let seitRundblick = 0;

    // Die Deckkraft der Person (0 bis 1 je Pixel) in einem Ausschnitt des Bilds, ohne Flecken
    const erkennen = (frame, [x, y, b, h]) => {
        const [breite, hoehe] = [frame.displayWidth, frame.displayHeight];
        kontext.drawImage(frame, x * breite, y * hoehe, b * breite, h * hoehe, 0, 0, KANTE, KANTE);
        const ergebnis = segmenter.segment(blatt);
        try {
            const masken = ergebnis.confidenceMasks;
            if (!masken?.length) throw new Error('MediaPipe lieferte keine Deckkraft.');
            // Gibt es mehrere Ebenen, ist die erste der Hintergrund (so auch bei LiveKit).
            // Alles herauslesen, ehe das Ergebnis freigegeben wird
            const erste = masken[0];
            const umkehren = masken.length > 1;
            const werte = Float32Array.from(erste.getAsFloat32Array(), (wert) => (umkehren ? 1 - wert : wert));
            return { werte: saeubern(werte, erste.width, erste.height), breite: erste.width, hoehe: erste.height };
        } finally {
            ergebnis.close();
        }
    };

    return {
        name: 'mediapipe',
        // Die Deckkraft der Person (0 bis 1 je Pixel) in bereich [x, y, Breite, Höhe] des Bilds
        async alpha(frame) {
            const anfang = performance.now();
            const groesse = `${frame.displayWidth}x${frame.displayHeight}`;
            if (groesse !== bildGroesse) {
                bildGroesse = groesse;
                ausschnitt = [...GANZES_BILD];
            }
            const bereich = ausschnitt;
            const { werte, breite, hoehe } = erkennen(frame, bereich);
            const dauerMs = performance.now() - anfang;
            let kasten = personenKasten(werte, breite, hoehe, bereich);
            seitRundblick += 1;
            if (seitRundblick >= RUNDBLICK_NACH && bereich[2] * bereich[3] < 0.98) {
                seitRundblick = 0;
                const ganz = erkennen(frame, GANZES_BILD);
                const weiter = personenKasten(ganz.werte, ganz.breite, ganz.hoehe);
                if (kasten && weiter) kasten = kasten.map((wert, i) => (i < 2 ? Math.min(wert, weiter[i]) : Math.max(wert, weiter[i])));
                else kasten ??= weiter;
            }
            ausschnitt = naechsterAusschnitt(bereich, kasten);
            return { werte, breite, hoehe, bereich, bogen, dauerMs };
        },
        async schliessen() {
            await segmenter.close();
        },
    };
}

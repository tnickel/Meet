// Erkennung der Person mit dem kleinen Modell von MediaPipe (selfie_segmenter, Apache-2.0) auf
// dem Prozessor. Es läuft auf jedem Rechner, sieht aber kein feines Haar; die Nachbearbeitung
// gleicht das zum Teil aus.

import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

export const VISION_ORDNER = '/hintergrund/wasm';
export const MODELL_URL = '/hintergrund/selfie_segmenter.tflite';
// Längste Kante des Bilds, das MediaPipe bekommt: das Modell rechnet ohnehin mit 256 × 256,
// ein kleineres Bild spart das Umrechnen der Deckkraft
const KANTE = 640;

// Erstellt den Motor
export async function createMediaPipe() {
    const dateien = await FilesetResolver.forVisionTasks(VISION_ORDNER);
    const segmenter = await ImageSegmenter.createFromOptions(dateien, {
        baseOptions: { modelAssetPath: MODELL_URL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
    });

    let blatt = null;
    let kontext = null;
    let [breite, hoehe] = [0, 0];
    let letzteZeit = -1;

    return {
        name: 'mediapipe',
        // Die Deckkraft der Person (0 bis 1 je Pixel) in der Größe des verkleinerten Bilds
        async alpha(frame) {
            const anfang = performance.now();
            const massstab = Math.min(1, KANTE / Math.max(frame.displayWidth, frame.displayHeight));
            const neuBreite = Math.max(1, Math.round(frame.displayWidth * massstab));
            const neuHoehe = Math.max(1, Math.round(frame.displayHeight * massstab));
            if (neuBreite !== breite || neuHoehe !== hoehe || !blatt) {
                [breite, hoehe] = [neuBreite, neuHoehe];
                blatt = new OffscreenCanvas(breite, hoehe);
                kontext = blatt.getContext('2d', { willReadFrequently: true });
            }
            kontext.drawImage(frame, 0, 0, breite, hoehe);
            // Die Zeitmarken müssen steigen; die des Bilds tun das (Mikrosekunden)
            const zeit = Math.max(frame.timestamp, letzteZeit + 1);
            letzteZeit = zeit;
            const ergebnis = segmenter.segmentForVideo(blatt, zeit);
            const masken = ergebnis.confidenceMasks;
            if (!masken?.length) {
                ergebnis.close();
                throw new Error('MediaPipe lieferte keine Deckkraft.');
            }
            // Gibt es mehrere Ebenen, ist die erste der Hintergrund (so auch bei LiveKit).
            // Alles herauslesen, ehe das Ergebnis freigegeben wird
            const erste = masken[0];
            const roh = erste.getAsFloat32Array();
            const breiteMaske = erste.width;
            const hoeheMaske = erste.height;
            const werte = masken.length > 1 ? roh.map((wert) => 1 - wert) : roh;
            ergebnis.close();
            return { werte, breite: breiteMaske, hoehe: hoeheMaske, dauerMs: performance.now() - anfang };
        },
        async schliessen() {
            await segmenter.close();
        },
    };
}

// Hintergrund hinter der eigenen Person: Weichzeichner oder ein Hintergrundbild. Der Browser
// der jeweiligen Person erkennt sie vor der Kamera und ersetzt dahinter alles; die anderen
// erhalten einfach das fertige Videosignal.
//
// Dieser Ordner wird als eigenes Bündel gebaut (public/js/hintergrund.bundle.js) und erst
// geladen, wenn jemand einen Hintergrund wählt:
//   index.js        Einstieg: die Erkennung in der Form, die LiveKit erwartet, und die fertigen
//                   Lösungen aus dem Netz, die sich zum Vergleichen wählen lassen
//   transformer.js  die Verarbeitungskette Bild für Bild und die Wahl der Stufe
//   stufe.js        welche Erkennung dieser Rechner schafft (reine Logik, im Node prüfbar)
//   kurztest.js     misst die Grafikkarte, ohne die großen Dateien zu laden
//   modnet.js       Erkennung mit MODNet auf einer starken Grafikkarte (WebGPU), am genauesten;
//                   dazu Robust Video Matting, eine der fertigen Lösungen (gleiche Rechenbibliothek)
//   mediapipe.js    Erkennung mit MediaPipe: großes Modell auf jeder Grafikkarte, kleines auf
//                   dem Prozessor, das läuft überall
//   verfeinerung.js genaue Kante, Zeitglättung, Entmischen, Zusammensetzen (WebGL2)
//
// Die Modelle und die Rechenbibliotheken liegen auf dem eigenen Server statt bei einem CDN
// (public/hintergrund). Die Dateien kopiert scripts/build-client.js dorthin.

import { BackgroundTransformer, ProcessorWrapper } from '@livekit/track-processors';
import { createProcessor } from './transformer.js';
import { createRvm } from './modnet.js';

const ORDNER = '/hintergrund';

// ─── Fertige Lösungen aus dem Netz ───
// Zum Vergleichen mit der eigenen Erkennung, im Fenster „Hintergrund" wählbar. Jede rechnet mit
// ihrem eigenen Modell und ihrer eigenen Glättung, so wie ihre Hersteller sie gebaut haben; die
// Regler der Feineinstellung gelten für sie nicht. Alle rechnen im Browser, ihre Dateien liegen
// auf dem eigenen Server. Herkunft und Lizenzen: public/hintergrund/QUELLEN.md
//
// Jede Funktion lädt ihre Lösung und liefert
//   { name, zeichne(frame, { bildPfad, blatt, weich }) → das fertige Bild, schliessen() }
// bildPfad und blatt: das Hintergrundbild, als Adresse und fertig zugeschnitten; ohne sie gilt
// der Weichzeichner in der Stärke weich. createRvm liefert stattdessen nur die Deckkraft (alpha)

// Der fertige Filter von LiveKit, dem Meeting-Server selbst (Apache-2.0): das kleine Modell von
// MediaPipe auf der Grafikkarte
async function createLiveKit() {
    const assetPaths = { tasksVisionFileSet: `${ORDNER}/wasm`, modelAssetPath: `${ORDNER}/selfie_segmenter.tflite` };
    const flaeche = new OffscreenCanvas(16, 16);
    const filter = new BackgroundTransformer({ blurRadius: 12, assetPaths, temporalSmoothing: true });
    // Ein Video-Element verlangt der Filter nur, um damit sein erstes Bild abzuwarten: Das reicht er
    // roh weiter, und es zeigt den Raum. Darum gilt für ihn schon das erste als eines der späteren
    await filter.init({ outputCanvas: flaeche, inputElement: document.createElement('video') });
    filter.isFirstFrame = false;
    let gewaehlt = null;
    return {
        name: 'livekit',
        async zeichne(frame, { bildPfad, weich }) {
            const wahl = bildPfad ?? weich;
            if (wahl !== gewaehlt) {
                await filter.update(bildPfad ? { imagePath: bildPfad, blurRadius: undefined } : { imagePath: undefined, blurRadius: weich });
                gewaehlt = wahl;
            }
            // Der Filter schließt das Bild, das er bekommt. Fehler meldet er nur in der Konsole
            let fertig = null;
            await filter.transform(frame.clone(), { enqueue: (bild) => (fertig = bild) });
            if (!fertig) throw new Error('Der Filter von LiveKit hat kein Bild geliefert.');
            return fertig;
        },
        schliessen: () => filter.destroy(),
    };
}

// Der Filter von Twilio, einem großen Anbieter für Videotelefonie (BSD-3-Clause): das kleine
// Modell von Google auf dem Prozessor, mit geglätteter Kante
async function createTwilio() {
    const paket = await import('@twilio/video-processors');
    const { GaussianBlurBackgroundProcessor, VirtualBackgroundProcessor } = paket.default ?? paket;
    const optionen = { assetsPath: `${ORDNER}/twilio/`, useWebWorker: false };
    const flaeche = document.createElement('canvas');
    let filter = null;
    let gewaehlt = null;
    const waehlen = async ({ bildPfad, weich }) => {
        // Am Regler gezogen: Nur die Stärke ändert sich, der Filter bleibt
        if (!bildPfad && filter instanceof GaussianBlurBackgroundProcessor) {
            filter.blurFilterRadius = weich;
            return;
        }
        let neu;
        if (bildPfad) {
            const bild = new Image();
            bild.src = bildPfad;
            await bild.decode();
            neu = new VirtualBackgroundProcessor({ ...optionen, backgroundImage: bild, fitType: 'Cover' });
        } else {
            neu = new GaussianBlurBackgroundProcessor({ ...optionen, blurFilterRadius: weich });
        }
        await neu.loadModel();
        filter = neu;
    };
    return {
        name: 'twilio',
        async zeichne(frame, einstellung) {
            const wahl = einstellung.bildPfad ?? einstellung.weich;
            if (wahl !== gewaehlt) {
                await waehlen(einstellung);
                gewaehlt = wahl;
            }
            if (flaeche.width !== frame.displayWidth || flaeche.height !== frame.displayHeight) {
                flaeche.width = frame.displayWidth;
                flaeche.height = frame.displayHeight;
            }
            await filter.processFrame(frame, flaeche);
            return flaeche;
        },
        async schliessen() {
            filter = null;
        },
    };
}

// LiteMatte von discipulab (MIT): ein eigenes kleines Modell auf dem Prozessor. Es bekommt die
// Maske des vorigen Bilds mit und folgt der Person mit einem Ausschnitt
async function createLiteMatteFilter() {
    const { createCompositor, createLiteMatte } = await import('litematte');
    const modell = await createLiteMatte({ modelUrl: `${ORDNER}/litematte/modell/`, wasmPaths: `${ORDNER}/litematte/wasm/` });
    const mischer = createCompositor(document.createElement('canvas'));
    const blatt = document.createElement('canvas');
    const kontext = blatt.getContext('2d', { willReadFrequently: true });
    let gewaehlt = null;
    let hintergrund = null;
    return {
        name: 'litematte',
        async zeichne(frame, { bildPfad, blatt: bild }) {
            if (blatt.width !== frame.displayWidth || blatt.height !== frame.displayHeight) {
                blatt.width = frame.displayWidth;
                blatt.height = frame.displayHeight;
                gewaehlt = null;
            }
            // Der Mischer lädt ein Bild nur neu, wenn es ein anderes Objekt ist
            if (bildPfad !== gewaehlt) {
                hintergrund = bild ? await createImageBitmap(bild) : undefined;
                gewaehlt = bildPfad;
            }
            kontext.drawImage(frame, 0, 0);
            const { data } = kontext.getImageData(0, 0, blatt.width, blatt.height);
            const { mask, width, height } = await modell.segment(data, blatt.width, blatt.height);
            mischer.render(blatt, mask, width, height, hintergrund);
            return mischer.canvas;
        },
        async schliessen() {
            modell.dispose();
            mischer.dispose();
        },
    };
}

const FERTIGE = { rvm: createRvm, litematte: createLiteMatteFilter, livekit: createLiveKit, twilio: createTwilio };

// options: { mode: 'background-blur', blurRadius } oder
//          { mode: 'virtual-background', imagePath }
export function createBackgroundProcessor(options) {
    // Die Anzeige prüft das schon (isBackgroundSupported in background.js); hier nur zur Sicherheit
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    if (!context || !ProcessorWrapper.isSupported) throw new Error('Die Hintergrund-Erkennung kann dieser Browser nicht ausführen.');
    return createProcessor(options, FERTIGE);
}

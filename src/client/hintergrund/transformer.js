// Die Verarbeitungskette der Hintergrund-Erkennung, Bild für Bild:
//   Kamerabild → Deckkraft vom Motor (MODNet oder MediaPipe auf der Grafikkarte, zur Not
//   MediaPipe auf dem Prozessor) → Nachbearbeitung (genaue Kante, Zeitglättung, Entmischen) → Zusammensetzen
//   vor Weichzeichner oder Bild → fertiges Bild an die Leitung
// Sie passt in den Rahmen von LiveKit (ProcessorWrapper), der die Bilder durch die Leitung
// des Browsers schickt und sich um schwächere Browser kümmert.

import { ProcessorWrapper } from '@livekit/track-processors';
import { AUSFALL_EVENT, ERHOLT_EVENT, parseTuning, readStage } from '../background.js';
import { createRefinement } from './verfeinerung.js';
import { createModnet } from './modnet.js';
import { createMediaPipe } from './mediapipe.js';
import { messeGrafikkarte } from './kurztest.js';
import { STUFEN, AUTO, parseWunsch, istEchteGrafikkarte, waehleStufe, modnetGroesse, reglerWerte, createAnpassung, createUeberbrueckung } from './stufe.js';

// So viele Bilder lang wird ein Aussetzer höchstens überbrückt (bei „Umriss festhalten" 100 %)
const UEBERBRUECKEN = 20;
// Nach so vielen Bildern am Stück ohne Ergebnis gilt die Erkennung als ausgefallen
const AUSFALL_NACH = 15;
const AUS = 'aus';
const WEICH = 'weich';
const BILD = 'bild';

// Die gewählte Stufe aus dem Browser-Speicher, ohne eigene Wahl die Vorgabe. 'auto' heißt: nach
// Messung (siehe parseWunsch). Manche Browser sperren schon den Zugriff auf den Speicher
const leseWunsch = () => {
    let speicher = null;
    try {
        speicher = globalThis.localStorage;
    } catch {
        // dann gilt die Vorgabe
    }
    return parseWunsch(readStage(speicher));
};

// Die Grafikkarte dieser Seite: einmal gewählt und gemessen, dann für jede Erkennung der
// Seite dieselbe. (Die Rechenbibliothek legt sich nach ihrem ersten Gebrauch auf ein Gerät
// fest und nimmt kein anderes mehr an.) null ohne WebGPU oder nur als Softwarenachbildung
let karte = null;

async function grafikkarteMessen() {
    karte ??= await messen();
    return karte;
}

async function messen() {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter || adapter.isFallbackAdapter) return null;
        const device = await adapter.requestDevice();
        // Fällt die Karte aus (Treiberneustart), wird beim nächsten Mal neu gemessen
        device.lost?.then((grund) => {
            if (grund?.reason !== 'destroyed') karte = null;
        });
        const kurztest = await messeGrafikkarte(device);
        if (kurztest === null) return null;
        return { device, kurztest };
    } catch {
        return null;
    }
}

// Lädt ein Hintergrundbild (Adresse oder eingefügte Bilddaten)
function ladeBild(pfad) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => createImageBitmap(img).then(resolve, reject);
        img.onerror = () => reject(new Error('Das Hintergrundbild ist nicht lesbar.'));
        img.src = pfad;
    });
}

export class HintergrundTransformer {
    constructor() {
        // Der Zustand der Erkennung, für Prüfungen und die Fehlersuche (je Bild aktualisiert)
        this.info = { stufe: null, motor: null, wunsch: AUTO, kurztest: null, modellMs: 0, bildMs: 0, bilder: 0, fehler: 0, ausgesetzt: 0, bild: null, gleitkomma: null };
        this.canvas = undefined;
        this.gl = undefined;
        this.verfeinerung = undefined;
        this.motor = undefined;
        this.karte = undefined;
        this.stufe = STUFEN.length - 1;
        // Ein neuer Motor wird gerade geladen
        this.wechselt = false;
        this.anpassung = undefined;
        this.kante = 1;
        // Die Werte der Regler (TUNING in background.js)
        this.regler = parseTuning(null);
        this.ueberbrueckung = createUeberbrueckung();
        this.fest = false;
        this.modus = AUS;
        this.bild = null;
        this.bildPfad = null;
        this.hintergrundBlatt = null;
        this.hintergrundNeu = false;
        this.beschaftigt = false;
        this.zerstoert = false;
        this.fehlerFolge = 0;
        // Das vorab geladene Bild der Anfangseinstellung (siehe createProcessor)
        this.vorladen = null;
        // [Breite, Höhe] des letzten Bilds, für das die Nachbearbeitung eingerichtet ist
        this.bildGroesse = null;
    }

    get breite() {
        return this.canvas?.width ?? 0;
    }

    get hoehe() {
        return this.canvas?.height ?? 0;
    }

    async init({ outputCanvas }) {
        this.transformer = new TransformStream({ transform: (frame, controller) => this.transform(frame, controller) });
        this.zerstoert = false;
        this.canvas = outputCanvas;
        this.gl = outputCanvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: false });
        if (!this.gl) throw new Error('Dieser Browser gibt keinen WebGL2-Zusammenhang her.');
        // Geht der Zusammenhang zur Grafikkarte verloren, läuft bis auf weiteres das Kamerabild
        // unverändert durch; nach der Wiederherstellung beginnt die Nachbearbeitung von vorn
        outputCanvas.addEventListener?.('webglcontextlost', (ereignis) => {
            ereignis.preventDefault();
            this.verfeinerung = undefined;
        });
        outputCanvas.addEventListener?.('webglcontextrestored', () => {
            this.verfeinerung = createRefinement(this.gl);
            this.bildGroesse = null;
        });
        this.verfeinerung = createRefinement(this.gl);
        this.info.gleitkomma = this.verfeinerung.gleitkomma;
        await this.vorladen;
        await this.motorLaden();
    }

    // Wählt die Stufe und lädt ihren Motor
    async motorLaden() {
        const wunsch = leseWunsch();
        this.info.wunsch = wunsch;
        this.fest = wunsch !== AUTO;
        // Für MediaPipe wird die Grafikkarte gar nicht erst geweckt
        this.karte = wunsch.startsWith('mediapipe') ? null : await grafikkarteMessen();
        this.info.kurztest = this.karte?.kurztest ?? null;
        const auskunft = this.gl.getExtension('WEBGL_debug_renderer_info');
        const webgl = istEchteGrafikkarte(this.gl.getParameter(auskunft ? auskunft.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER));
        this.stufe = waehleStufe({ webgpu: Boolean(this.karte), webgl, kurztest: this.karte?.kurztest ?? 0, wunsch });
        this.fehlerFolge = 0;
        await this.motorWechseln();
    }

    // Lädt den Motor der aktuellen Stufe; klappt das nicht, kommt die nächste Stufe dran
    async motorWechseln() {
        let letzteMeldung = null;
        this.wechselt = true;
        for (; this.stufe < STUFEN.length; this.stufe += 1) {
            const stufe = STUFEN[this.stufe];
            try {
                const motor = stufe.motor === 'modnet' ? await createModnet({ device: this.karte?.device, groesse: () => modnetGroesse(this.breite, this.hoehe, stufe) }) : await createMediaPipe({ modell: stufe.modell });
                if (this.zerstoert) {
                    this.wechselt = false;
                    await motor.schliessen().catch(() => {});
                    return;
                }
                const alter = this.motor;
                this.motor = motor;
                this.kante = stufe.kante;
                this.ueberbrueckung.neu();
                this.anpassung = createAnpassung({ schwelleMs: stufe.schwelleMs });
                this.wechselt = false;
                await alter?.schliessen().catch(() => {});
                this.info.stufe = stufe.name;
                this.info.motor = stufe.motor;
                return;
            } catch (fehler) {
                letzteMeldung = fehler;
                console.error(`Meet: Erkennung der Stufe ${stufe.name} nicht geladen.`, fehler);
            }
        }
        this.wechselt = false;
        this.motor = undefined;
        throw letzteMeldung ?? new Error('Die Erkennung ließ sich nicht laden.');
    }

    // Zur Laufzeit: wird der Motor zu langsam, kommt eine Stufe tiefer. Der alte läuft weiter,
    // bis der neue bereit ist (so lange zählt seine Zeit nicht, sonst fiele er gleich zwei Stufen)
    anpassen(dauerMs) {
        if (this.fest || this.wechselt || !this.anpassung || this.stufe >= STUFEN.length - 1) return;
        const schritte = this.anpassung.messe(dauerMs);
        if (!schritte) return;
        this.stufe = Math.min(STUFEN.length - 1, this.stufe + schritte);
        this.motorWechseln().catch(() => {});
    }

    async transform(frame, controller) {
        // Im Zettelkasten-Weg (Browser ohne die moderne Leitung) ruft der Rahmen auf, ohne zu
        // warten: ein Bild, das währenddessen kommt, wird übersprungen
        if (this.beschaftigt) {
            frame.close();
            return;
        }
        this.beschaftigt = true;
        let weitergereicht = false;
        try {
            const breite = frame.displayWidth;
            const hoehe = frame.displayHeight;
            if (!(breite > 0 && hoehe > 0)) return;
            if (this.zerstoert || this.modus === AUS || !this.motor || !this.verfeinerung) {
                controller.enqueue(frame);
                weitergereicht = true;
                return;
            }
            // Nur für den Browser-Test: so lässt sich ein Versagen des Motors nachstellen
            if (globalThis.__meetHintergrundStoerung) throw new Error('Meet: Versagen nachgestellt (Test)');
            // Die Zeichenfläche hat schon die Größe des Bilds (der Rahmen richtet sie ein); die
            // Nachbearbeitung wird mit dem ersten Bild (oder einer neuen Kamera) neu eingerichtet
            if (!this.bildGroesse || breite !== this.bildGroesse[0] || hoehe !== this.bildGroesse[1]) {
                this.canvas.width = breite;
                this.canvas.height = hoehe;
                this.verfeinerung.resize(breite, hoehe);
                this.bildGroesse = [breite, hoehe];
                this.ueberbrueckung.neu();
                this.hintergrundNeu = true;
            }
            const anfang = performance.now();
            const roh = this.ueberbrueckung.pruefe(await this.motor.alpha(frame), Math.round((UEBERBRUECKEN * this.regler.halten) / 100));
            if (this.zerstoert) return;
            const nachModell = performance.now();
            this.verfeinerung.bild(frame);
            const { bogen, ...werte } = reglerWerte(this.regler, roh.bogen);
            this.verfeinerung.alpha(roh.werte, roh.breite, roh.hoehe, { bereich: roh.bereich, bogen });
            this.verfeinerung.verfeinern({ kante: this.kante, ...werte });
            if (this.modus === BILD && this.bild) {
                const neu = this.hintergrundNeu;
                if (neu) {
                    // Das Bild füllt das Kamerabild, ohne sich zu verzerren; was übersteht, fällt weg
                    const massstab = Math.max(breite / this.bild.width, hoehe / this.bild.height);
                    const [b, h] = [this.bild.width * massstab, this.bild.height * massstab];
                    this.hintergrundBlatt ??= new OffscreenCanvas(breite, hoehe);
                    this.hintergrundBlatt.width = breite;
                    this.hintergrundBlatt.height = hoehe;
                    this.hintergrundBlatt.getContext('2d').drawImage(this.bild, (breite - b) / 2, (hoehe - h) / 2, b, h);
                    this.hintergrundNeu = false;
                }
                this.verfeinerung.zusammensetzen({ bildQuelle: this.hintergrundBlatt, neu });
            } else {
                this.verfeinerung.zusammensetzen({ weich: this.regler.unschaerfe });
            }
            controller.enqueue(new VideoFrame(this.canvas, { timestamp: frame.timestamp }));
            const info = this.info;
            info.modellMs = Math.round(nachModell - anfang);
            info.bildMs = Math.round(performance.now() - anfang);
            info.bilder += 1;
            if (this.ueberbrueckung.ausgesetzt) info.ausgesetzt += 1;
            info.bild = `${breite}x${hoehe}`;
            if (this.fehlerFolge >= AUSFALL_NACH) globalThis.dispatchEvent?.(new Event(ERHOLT_EVENT));
            this.fehlerFolge = 0;
            this.anpassen(roh.dauerMs);
        } catch (fehler) {
            this.ausfall(fehler);
        } finally {
            if (!weitergereicht) frame.close();
            this.beschaftigt = false;
        }
    }

    // Ein Bild ließ sich nicht rechnen: Es wird übersprungen, die anderen sehen das letzte
    // weiter. Das Kamerabild unverändert durchzureichen verräte den Raum, den die Person mit
    // ihrem Hintergrund verbergen will
    ausfall(fehler) {
        if (this.zerstoert) return;
        this.info.fehler += 1;
        this.fehlerFolge += 1;
        // Nur das erste Bild einer Störung und dann jedes dreißigste melden: dreißig Meldungen
        // in der Sekunde helfen niemandem
        if (this.fehlerFolge === 1 || this.fehlerFolge % 30 === 0) console.error('Meet: Hintergrund konnte für dieses Bild nicht gerechnet werden.', fehler);
        // Versagt der Motor immer wieder (etwa die Grafikkarte ist ausgefallen), kommt eine
        // Stufe tiefer. Ein erzwungener Motor bleibt, wie gewählt
        if (this.fehlerFolge === 3 && !this.fest && !this.wechselt && this.stufe < STUFEN.length - 1) {
            this.stufe += 1;
            this.motorWechseln().catch(() => {});
        }
        if (this.fehlerFolge === AUSFALL_NACH) globalThis.dispatchEvent?.(new Event(AUSFALL_EVENT));
    }

    // Ändert den Hintergrund: { blurRadius } für den Weichzeichner, { imagePath } für ein Bild.
    // Was gerade läuft, bleibt zu sehen, bis das neue Bild geladen ist
    async update({ blurRadius, imagePath } = {}) {
        if (typeof blurRadius === 'number') {
            // Wie stark, sagt der Regler (unschaerfe)
            this.modus = WEICH;
        }
        if (typeof imagePath === 'string') {
            this.bildPfad = imagePath;
            const bild = await ladeBild(imagePath);
            // Währenddessen wurde ein anderes Bild gewählt
            if (this.bildPfad !== imagePath) {
                bild.close();
                return;
            }
            this.bild?.close();
            this.bild = bild;
            this.modus = BILD;
            this.hintergrundNeu = true;
        }
    }

    // Übernimmt die Werte der Regler; sie gelten ab dem nächsten Bild
    einstellen(regler) {
        this.regler = parseTuning(regler);
    }

    async restart(initOptions) {
        await this.destroy();
        await this.init(initOptions);
    }

    async destroy() {
        this.zerstoert = true;
        const motor = this.motor;
        this.motor = undefined;
        await motor?.schliessen().catch(() => {});
        this.verfeinerung?.aufraeumen();
        this.verfeinerung = undefined;
        this.bild?.close();
        this.bild = null;
        this.hintergrundBlatt = null;
        this.karte = undefined;
        this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
        this.gl = undefined;
        this.canvas = undefined;
    }
}

// Erstellt die Erkennung in der Form, die LiveKit von einer Verarbeitung erwartet:
//   createProcessor({ mode: 'background-blur', blurRadius }) oder
//   createProcessor({ mode: 'virtual-background', imagePath })
// und zum Umschalten ohne Abreißen: processor.switchTo(...)
export function createProcessor(options, name = 'meet-hintergrund') {
    const transformer = new HintergrundTransformer();
    // Für Prüfungen und die Fehlersuche: der Zustand der letzten Erkennung dieser Seite
    globalThis.__meetHintergrund = transformer.info;
    const processor = new ProcessorWrapper(transformer, name, { maxFps: 30 });
    const einstellungen = (wert) => {
        if (wert.mode === 'background-blur') return { blurRadius: wert.blurRadius ?? 12 };
        if (wert.mode === 'virtual-background') return { imagePath: wert.imagePath };
        return {};
    };
    // Das Bild der Anfangseinstellung lädt schon jetzt; init() wartet darauf. Lädt es nicht,
    // scheitert das Einrichten und die Anzeige sagt es
    transformer.vorladen = transformer.update(einstellungen(options));
    processor.switchTo = (wert) => processor.updateTransformerOptions(einstellungen(wert));
    // Die Regler der Feineinstellung, und: die von Hand gewählte Stufe neu lesen und laden
    processor.tune = (regler) => transformer.einstellen(regler);
    processor.reloadStage = () => transformer.motorLaden();
    return processor;
}

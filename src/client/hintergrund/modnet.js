// Erkennung der Person mit MODNet (ein Modell zum Freistellen eines Porträts, Apache-2.0) über
// ONNX Runtime Web auf der Grafikkarte (WebGPU). Bewusst in der Version 1.22.0: neuere
// Versionen rechnen dieses Modell auf WebGPU falsch (im Versuchsfeld geprüft, 14.12.2026).
// Die Dateien der Rechenbibliothek lädt die Seite erst, wenn dieser Motor gewählt ist.

export const ORT_ORDNER = '/hintergrund/ort';
export const MODELL_URL = '/hintergrund/modnet_fp32.onnx';

// Wandelt ein Bild (r, g, b, a je Pixel, Zeile für Zeile) in die Eingabe des Modells um:
// je Farbe eine Ebene (r, g, b), Werte von -1 bis 1. Reine Rechnung, im Node prüfbar
export function nachTensor(rgba, breite, hoehe) {
    const ebene = breite * hoehe;
    const daten = new Float32Array(3 * ebene);
    for (let i = 0, p = 0; i < ebene; i += 1, p += 4) {
        daten[i] = (rgba[p] / 255 - 0.5) * 2;
        daten[ebene + i] = (rgba[p + 1] / 255 - 0.5) * 2;
        daten[2 * ebene + i] = (rgba[p + 2] / 255 - 0.5) * 2;
    }
    return daten;
}

let ortVersprechen = null;

// Lädt die Rechenbibliothek (einmal je Seite). Bewusst über eine Variable, damit beim Bündeln
// die Adresse nicht als Datei im Projekt gesucht wird.
const ladeOrt = () => {
    ortVersprechen ??= import(`${ORT_ORDNER}/ort.webgpu.min.mjs`).catch((fehler) => {
        ortVersprechen = null;
        throw fehler;
    });
    return ortVersprechen;
};

// Erstellt den Motor. groesse() liefert die Eingangsgröße [Breite, Höhe] für das laufende Bild
// (siehe modnetGroesse in stufe.js). device: das WebGPU-Gerät, auf dem gerechnet wird
export async function createModnet({ device, groesse }) {
    const ort = await ladeOrt();
    ort.env.wasm.wasmPaths = { mjs: `${ORT_ORDNER}/ort-wasm-simd-threaded.jsep.mjs`, wasm: `${ORT_ORDNER}/ort-wasm-simd-threaded.jsep.wasm` };
    // Das Gerät nur setzen, solange keins da ist: Nach ihrem ersten Gebrauch legt die
    // Bibliothek es fest (die Eigenschaft wird schreibgeschützt) und nimmt kein anderes mehr
    // an. Deshalb misst transformer.js die Grafikkarte nur einmal je Seite
    if (device && !ort.env.webgpu.device) ort.env.webgpu.device = device;
    // Beim Anlegen schreibt die Bibliothek zwei Warnungen in die Konsole (dass Formrechnungen
    // auf dem Prozessor laufen). Für dieses Modell ist das die Regel, und die Bibliothek in
    // dieser Fassung druckt sie ungeachtet ihrer eingestellten Stufe (gemessen 14.12.2026)
    const sitzung = await ort.InferenceSession.create(MODELL_URL, { executionProviders: ['webgpu'] });

    // Das verkleinerte Kamerabild, von dem das Modell rechnet. Ein Blatt für alle Bilder
    let blatt = null;
    let kontext = null;
    let [breite, hoehe] = [0, 0];

    return {
        name: 'modnet',
        // Die Deckkraft der Person (0 bis 1 je Pixel, Zeile für Zeile) in der Größe der Eingabe
        async alpha(frame) {
            const anfang = performance.now();
            const [neuBreite, neuHoehe] = groesse();
            if (neuBreite !== breite || neuHoehe !== hoehe || !blatt) {
                [breite, hoehe] = [neuBreite, neuHoehe];
                blatt = new OffscreenCanvas(breite, hoehe);
                kontext = blatt.getContext('2d', { willReadFrequently: true });
            }
            kontext.drawImage(frame, 0, 0, breite, hoehe);
            const daten = nachTensor(kontext.getImageData(0, 0, breite, hoehe).data, breite, hoehe);
            const heraus = await sitzung.run({ input: new ort.Tensor('float32', daten, [1, 3, hoehe, breite]) });
            return { werte: heraus.output.data, breite, hoehe, dauerMs: performance.now() - anfang };
        },
        async schliessen() {
            await sitzung.release?.();
        },
    };
}

// Erkennung der Person mit MODNet (ein Modell zum Freistellen eines Porträts, Apache-2.0) über
// ONNX Runtime Web auf der Grafikkarte (WebGPU). Bewusst in der Version 1.22.0: neuere
// Versionen rechnen dieses Modell auf WebGPU falsch (im Versuchsfeld geprüft, 14.12.2026).
// Die Dateien der Rechenbibliothek lädt die Seite erst, wenn dieser Motor gewählt ist.

export const ORT_ORDNER = '/hintergrund/ort';
export const MODELL_URL = '/hintergrund/modnet_fp32.onnx';
export const RVM_URL = '/hintergrund/rvm_mobilenetv3_fp32.onnx';

// Wandelt ein Bild (r, g, b, a je Pixel, Zeile für Zeile) in die Eingabe des Modells um:
// je Farbe eine Ebene (r, g, b), Werte von `von` bis 1. Reine Rechnung, im Node prüfbar
export function nachTensor(rgba, breite, hoehe, von = -1) {
    const ebene = breite * hoehe;
    const daten = new Float32Array(3 * ebene);
    const mal = (1 - von) / 255;
    for (let i = 0, p = 0; i < ebene; i += 1, p += 4) {
        daten[i] = rgba[p] * mal + von;
        daten[ebene + i] = rgba[p + 1] * mal + von;
        daten[2 * ebene + i] = rgba[p + 2] * mal + von;
    }
    return daten;
}

// Die Mitte der Messwerte: Ein einzelner Ausreißer zählt so nicht
export function mitte(werte) {
    const sortiert = [...werte].sort((a, b) => a - b);
    return sortiert[Math.floor(sortiert.length / 2)];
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

// Richtet die Rechenbibliothek ein; device: das WebGPU-Gerät, auf dem gerechnet wird
async function ortBereit(device) {
    const ort = await ladeOrt();
    ort.env.wasm.wasmPaths = { mjs: `${ORT_ORDNER}/ort-wasm-simd-threaded.jsep.mjs`, wasm: `${ORT_ORDNER}/ort-wasm-simd-threaded.jsep.wasm` };
    // Das Gerät nur setzen, solange keins da ist: Nach ihrem ersten Gebrauch legt die
    // Bibliothek es fest (die Eigenschaft wird schreibgeschützt) und nimmt kein anderes mehr
    // an. Deshalb misst transformer.js die Grafikkarte nur einmal je Seite
    if (device && !ort.env.webgpu.device) ort.env.webgpu.device = device;
    return ort;
}

// Erstellt den Motor. groesse() liefert die Eingangsgröße [Breite, Höhe] für das laufende Bild
// (siehe modnetGroesse in stufe.js). device: das WebGPU-Gerät, auf dem gerechnet wird
export async function createModnet({ device, groesse }) {
    const ort = await ortBereit(device);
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

// Fertige Lösung: Robust Video Matting (ByteDance, GPL-3.0). Das Modell ist für Videos gebaut: Es
// gibt sich von Bild zu Bild ein Gedächtnis (r1 bis r4) weiter und glättet darum von selbst.
// Es rechnet, wo es schneller geht: auf der Grafikkarte (device) oder auf dem Prozessor. Mit
// reicht rechnet es nur auf der Grafikkarte, und nur, wenn reicht(ms je Bild) zustimmt; sonst ist
// das Ergebnis null (die Vorgabe „Standard", siehe transformer.js).
// In der Modelldatei ist gegenüber dem Original nur das Aufrunden beim Verkleinern abgeschaltet,
// das die Rechenbibliothek auf der Grafikkarte nicht kann; darum sind die Maße innen Vielfache
// von 16, dann wird nie gerundet
export async function createRvm({ device = null, kurztest = 0, reicht = null } = {}) {
    const ort = await ortBereit(device);
    const antwort = await fetch(RVM_URL);
    if (!antwort.ok) throw new Error(`Das Modell ist nicht ladbar (${antwort.status}).`);
    const modell = new Uint8Array(await antwort.arrayBuffer());
    const leer = () => Object.fromEntries(['r1i', 'r2i', 'r3i', 'r4i'].map((name) => [name, new ort.Tensor('float32', new Float32Array(1), [1, 1, 1, 1])]));
    // Innen rechnet das Modell in halber Größe der Eingabe. Das freigestellte Bild (fgr), das es auch
    // liefern könnte, braucht Meet nicht
    const rechne = (sitzung, daten, breite, hoehe, gedaechtnis) =>
        sitzung.run({ src: new ort.Tensor('float32', daten, [1, 3, hoehe, breite]), ...gedaechtnis, downsample_ratio: new ort.Tensor('float32', Float32Array.of(0.5), [1]) }, ['pha', 'r1o', 'r2o', 'r3o', 'r4o']);
    const weiter = ({ r1o, r2o, r3o, r4o }) => ({ r1i: r1o, r2i: r2o, r3i: r3o, r4i: r4o });

    // Anlegen und an sieben leeren Bildern messen (die ersten beiden zählen nicht: Da übersetzt die
    // Karte erst ihre Programme). Braucht danach ein Bild länger als hoechstens, ist es entschieden
    const anlegen = async (rechner, hoechstens = Infinity) => {
        const sitzung = await ort.InferenceSession.create(modell, { executionProviders: [rechner] });
        let gedaechtnis = leer();
        const zeiten = [];
        for (let i = 0; i < 7; i += 1) {
            const anfang = performance.now();
            gedaechtnis = weiter(await rechne(sitzung, new Float32Array(3 * 512 * 288), 512, 288, gedaechtnis));
            const dauer = performance.now() - anfang;
            if (i >= 2) zeiten.push(dauer);
            if (i >= 2 && dauer > hoechstens) break;
        }
        return { rechner, sitzung, ms: mitte(zeiten) };
    };
    const angelegt = [];
    if (reicht) {
        const karte = await anlegen('webgpu', 500).catch((fehler) => console.error('Meet: Robust Video Matting läuft nicht auf der Grafikkarte.', fehler));
        if (!karte || !reicht(karte.ms)) {
            await karte?.sitzung.release?.();
            return null;
        }
        angelegt.push(karte);
    } else {
        angelegt.push(await anlegen('wasm'));
    }
    // Eine auf dem Prozessor nachgebildete Grafikkarte (Kurztest unter 30) scheidet gleich aus
    if (!reicht && device && kurztest >= 30) await anlegen('webgpu', 2 * angelegt[0].ms).then((karte) => angelegt.push(karte), (fehler) => console.error('Meet: Robust Video Matting läuft nicht auf der Grafikkarte.', fehler));
    angelegt.sort((a, b) => a.ms - b.ms);
    const [{ sitzung, rechner, ms }, ...langsamer] = angelegt;
    for (const { sitzung: andere } of langsamer) await andere.release?.();
    // Die kurze Seite innen: je schneller der Rechner, desto genauer
    const innen = ms < 10 ? 288 : ms < 20 ? 176 : 144;

    let blatt = null;
    let kontext = null;
    let gedaechtnis = leer();
    return {
        name: 'rvm',
        rechner: rechner === 'webgpu' ? 'Grafikkarte' : 'Prozessor',
        // Die gemessene Zeit je Bild, für die Anzeige und die Fehlersuche
        messungMs: Math.round(ms),
        async alpha(frame) {
            const anfang = performance.now();
            const massstab = innen / Math.min(frame.displayWidth, frame.displayHeight);
            const [breite, hoehe] = [frame.displayWidth, frame.displayHeight].map((seite) => 2 * 16 * Math.round((seite * massstab) / 16));
            if (blatt?.width !== breite || blatt.height !== hoehe) {
                blatt = new OffscreenCanvas(breite, hoehe);
                kontext = blatt.getContext('2d', { willReadFrequently: true });
                gedaechtnis = leer();
            }
            kontext.drawImage(frame, 0, 0, breite, hoehe);
            const daten = nachTensor(kontext.getImageData(0, 0, breite, hoehe).data, breite, hoehe, 0);
            const heraus = await rechne(sitzung, daten, breite, hoehe, gedaechtnis);
            gedaechtnis = weiter(heraus);
            return { werte: heraus.pha.data, breite, hoehe, dauerMs: performance.now() - anfang };
        },
        async schliessen() {
            await sitzung.release?.();
        },
    };
}

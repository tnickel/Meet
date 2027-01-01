import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AUTO, FERTIGE, KURZTEST_GRENZE, STANDARD, STANDARD_GRENZE, STUFEN, createAnpassung, createUeberbrueckung, istEchteGrafikkarte, kartenName, modnetGroesse, parseWunsch, reglerWerte, reichtFuerStandard, waehleStufe } from '../src/client/hintergrund/stufe.js';
import { mitte, nachTensor } from '../src/client/hintergrund/modnet.js';
import { GANZES_BILD, istZuGross, naechsterAusschnitt, personenKasten, saeubern } from '../src/client/hintergrund/mediapipe.js';
import { DEFAULT_STAGE, STAGES, parseTuning } from '../src/client/background.js';
import { rootDir } from '../server/config.js';
import { startTestServer } from './helpers.js';

// Die Wahl der Stufe, ihre Anpassung zur Laufzeit und die Eingabe für MODNet sind reine Logik
// ohne Browser: hier im Node geprüft. Die Messzahlen stammen vom 14.12.2026 (RTX 4070 gegen
// kleine AMD-Einheit, siehe stufe.js)

describe('Stufen der Hintergrund-Erkennung', () => {
    it('von der stärksten zur schwächsten, MediaPipe zuletzt', () => {
        assert.deepEqual(
            STUFEN.map((stufe) => stufe.name),
            ['modnet-gross', 'modnet-klein', 'mediapipe-fein', 'mediapipe'],
        );
        assert.deepEqual(
            STUFEN.map((stufe) => stufe.motor),
            ['modnet', 'modnet', 'mediapipe', 'mediapipe'],
        );
    });

    it('ohne WebGPU rechnet MediaPipe: fein auf einer echten Grafikkarte, sonst klein', () => {
        assert.equal(waehleStufe({ webgpu: false, webgl: true }), 2);
        assert.equal(waehleStufe({ webgpu: false, webgl: true, kurztest: 99_999 }), 2);
        assert.equal(waehleStufe({ webgpu: false, webgl: false }), 3);
        assert.equal(waehleStufe({}), 3);
    });

    it('erkennt eine nur nachgebildete Grafikkarte', () => {
        for (const name of ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 'llvmpipe (LLVM 15.0.7, 256 bits)', 'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)']) assert.equal(istEchteGrafikkarte(name), false, name);
        for (const name of ['ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)', 'Apple GPU', 'Adreno (TM) 740', undefined]) assert.equal(istEchteGrafikkarte(name), true, String(name));
    });

    it('wählt nach dem Kurztest der Grafikkarte', () => {
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: 22_500 }), 0, 'RTX 4070: volle Größe');
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: 6_000 }), 1, 'Mittelklasse: verkleinert');
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: 175 }), 2, 'kleine Grafikeinheit: MediaPipe fein');
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: 0 }), 2, 'Kurztest ohne Ergebnis');
    });

    it('an den Grenzen zählt der Wert selbst noch zur stärkeren Stufe', () => {
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: KURZTEST_GRENZE['modnet-gross'] }), 0);
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: KURZTEST_GRENZE['modnet-gross'] - 1 }), 1);
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: KURZTEST_GRENZE['modnet-klein'] }), 1);
        assert.equal(waehleStufe({ webgpu: true, webgl: true, kurztest: KURZTEST_GRENZE['modnet-klein'] - 1 }), 2);
    });

    it('ein erzwungener Motor gilt ohne Messung', () => {
        assert.equal(waehleStufe({ webgpu: true, kurztest: 100, wunsch: 'modnet' }), 0);
        assert.equal(waehleStufe({ webgpu: false, wunsch: 'modnet' }), 0);
        assert.equal(waehleStufe({ webgpu: true, kurztest: 30_000, wunsch: 'mediapipe' }), 3);
        assert.equal(waehleStufe({ webgpu: false, webgl: false, wunsch: 'mediapipe-fein' }), 2);
    });

    it('das erzwungene Wort kennt nur seine drei Formen, sonst wird gemessen', () => {
        assert.equal(parseWunsch('modnet'), 'modnet');
        assert.equal(parseWunsch('mediapipe-fein'), 'mediapipe-fein');
        assert.equal(parseWunsch('mediapipe'), 'mediapipe');
        for (const wert of [null, undefined, '', 'auto', 'MODNET', 'MediaPipe', 'gpu', 42, {}]) assert.equal(parseWunsch(wert), AUTO);
    });

    it('jeder Filter der Auswahl kommt in der Erkennung an, die fertigen Lösungen sind in beiden dieselben', () => {
        for (const { value } of STAGES) assert.equal(parseWunsch(value), value);
        assert.deepEqual(
            STAGES.filter(({ value, fertig }) => fertig && value !== STANDARD).map(({ value }) => value),
            [...FERTIGE],
        );
        assert.equal(DEFAULT_STAGE, STANDARD);
    });

    it('der Standard braucht eine Grafikkarte, die Robust Video Matting flüssig schafft', () => {
        const { kurztest, ms } = STANDARD_GRENZE;
        // Ohne Karte, mit einer nachgebildeten, mit der kleinen AMD-Einheit: schon vor dem Laden nein
        for (const wert of [null, undefined, 0, 8, 175, kurztest - 1]) assert.equal(reichtFuerStandard({ kurztest: wert }), false, String(wert));
        assert.equal(reichtFuerStandard(), false);
        assert.equal(reichtFuerStandard({ kurztest }), true);
        // Die RTX 4070
        assert.equal(reichtFuerStandard({ kurztest: 22500, ms: 8 }), true);
        assert.equal(reichtFuerStandard({ kurztest: 22500, ms }), true);
        assert.equal(reichtFuerStandard({ kurztest: 22500, ms: ms + 1 }), false);
    });

    it('der Name der Grafikkarte ohne das Beiwerk von WebGL', () => {
        assert.equal(kartenName('ANGLE (AMD, AMD Radeon(TM) Graphics (0x0000164E) Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'AMD Radeon(TM) Graphics');
        assert.equal(kartenName('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'NVIDIA GeForce RTX 4070');
        assert.equal(kartenName('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'), 'Apple M2');
        assert.equal(kartenName('ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)'), 'Mesa Intel(R) UHD Graphics 620 (KBL GT2)');
        assert.equal(kartenName('Adreno (TM) 740'), 'Adreno (TM) 740');
        for (const wert of ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', '', null, undefined]) assert.equal(kartenName(wert), null);
    });
});

describe('Eingangsgröße für MODNet', () => {
    const [gross, klein] = STUFEN;

    it('Volles Bild im Seitenverhältnis 16 zu 9: 896 mal 512', () => {
        assert.deepEqual(modnetGroesse(1280, 720, gross), [896, 512]);
        assert.deepEqual(modnetGroesse(1920, 1080, gross), [896, 512]);
    });

    it('Hochformat-Kamera: gedreht, die kurze Seite bleibt 512', () => {
        assert.deepEqual(modnetGroesse(720, 1280, gross), [512, 896]);
        // Das Hochformat-Video aus dem Versuchsfeld (674 x 1280): 512 * 1280 / 674 ergibt 972, gerundet 960
        assert.deepEqual(modnetGroesse(674, 1280, gross), [512, 960]);
    });

    it('4 zu 3: die lange Seite folgt dem Bild', () => {
        assert.deepEqual(modnetGroesse(640, 480, gross), [672, 512]);
    });

    it('kleine Kameras werden auf die kurze Seite der Stufe hochgerechnet', () => {
        assert.deepEqual(modnetGroesse(320, 240, gross), [672, 512]);
        assert.deepEqual(modnetGroesse(320, 240, klein), [480, 352]);
    });

    it('die verkleinerte Stufe hat die kurze Seite 352', () => {
        assert.deepEqual(modnetGroesse(1280, 720, klein), [640, 352]);
    });

    it('immer Vielfache von 32, die lange höchstens das Doppelte der kurzen, das Format bleibt', () => {
        const bilder = [
            [1280, 720],
            [100, 1280],
            [4000, 100],
            [641, 479],
            [1, 1],
            [512, 512],
            [999, 331],
            [480, 640],
        ];
        for (const stufe of [gross, klein]) {
            for (const [breite, hoehe] of bilder) {
                const [b, h] = modnetGroesse(breite, hoehe, stufe);
                const fall = `${breite}x${hoehe}, Stufe ${stufe.name}`;
                assert.equal(b % 32, 0, `${fall}: Breite ${b}`);
                assert.equal(h % 32, 0, `${fall}: Höhe ${h}`);
                assert.equal(Math.min(b, h), stufe.kurzeSeite, `${fall}: kurze Seite`);
                assert.ok(Math.max(b, h) <= 2 * stufe.kurzeSeite, `${fall}: lange Seite ${Math.max(b, h)}`);
                // Querformat bleibt quer, Hochformat bleibt hoch
                assert.equal(b >= h, breite >= hoehe, `${fall}: Ausrichtung`);
            }
        }
    });
});

describe('Anpassung zur Laufzeit', () => {
    it('die ersten zwei Bilder zählen nicht (beim ersten Rechnen übersetzt die Karte erst)', () => {
        const anpassung = createAnpassung();
        assert.equal(anpassung.messe(900), 0);
        assert.equal(anpassung.messe(900), 0);
        assert.equal(anpassung.mittel, 0);
    });

    it('ein einzelnes sehr langsames Bild schaltet sofort zwei Stufen zurück', () => {
        const anpassung = createAnpassung();
        anpassung.messe(30);
        anpassung.messe(30);
        assert.equal(anpassung.messe(600), 2);
    });

    it('dauerhaft zu langsam: erst nach zehn Bildern am Stück, und nur eine Stufe', () => {
        const anpassung = createAnpassung();
        anpassung.messe(80);
        anpassung.messe(80);
        for (let i = 0; i < 9; i += 1) assert.equal(anpassung.messe(80), 0, `Bild ${i + 1}`);
        assert.equal(anpassung.messe(80), 1);
        // Danach ist wieder alles möglich
        assert.equal(anpassung.mittel, 0);
        assert.equal(anpassung.messe(10), 0);
    });

    it('zwischendurch schnell sein verschiebt das Zurückschalten: erst muss der Mittelwert wieder steigen', () => {
        const anpassung = createAnpassung();
        for (let i = 0; i < 12; i += 1) anpassung.messe(80);
        anpassung.messe(10);
        anpassung.messe(10);
        anpassung.messe(10);
        let ausgelöst = 0;
        for (let i = 0; i < 20; i += 1) {
            if (anpassung.messe(80) === 1) {
                ausgelöst += 1;
                // Vorher durfte es noch nicht so weit sein
                assert.ok(i >= 14, `nach ${i + 1} langsamen Bildern`);
            }
        }
        assert.equal(ausgelöst, 1);
    });

    it('ein Motor an der Grenze (unter 60 ms im Mittel) bleibt', () => {
        const anpassung = createAnpassung();
        for (let i = 0; i < 80; i += 1) assert.equal(anpassung.messe(59), 0);
    });

    it('nach einem Wechsel werden die ersten Bilder wieder nicht gezählt', () => {
        const anpassung = createAnpassung();
        anpassung.messe(30);
        anpassung.messe(30);
        anpassung.messe(30);
        anpassung.neu();
        assert.equal(anpassung.messe(900), 0);
        assert.equal(anpassung.messe(900), 0);
        assert.equal(anpassung.messe(30), 0);
        assert.equal(anpassung.messe(600), 2);
    });

    it('Zeiten ohne Wert (etwa 0) ändern nichts', () => {
        const anpassung = createAnpassung();
        anpassung.messe(30);
        anpassung.messe(30);
        anpassung.messe(30);
        assert.equal(anpassung.messe(0), 0);
        assert.equal(anpassung.messe(NaN), 0);
        assert.equal(anpassung.messe(80), 0);
    });
});

describe('Eingabe für MODNet', () => {
    it('legt die Farben in je eine Ebene und rechnet auf -1 bis 1 um', () => {
        // 2 mal 2 Pixel: schwarz, weiß, rot, grün
        const rgba = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255]);
        const daten = nachTensor(rgba, 2, 2);
        assert.ok(daten instanceof Float32Array);
        assert.equal(daten.length, 12);
        assert.deepEqual(Array.from(daten.slice(0, 4)), [-1, 1, 1, -1], 'Rot-Ebene');
        assert.deepEqual(Array.from(daten.slice(4, 8)), [-1, 1, -1, 1], 'Grün-Ebene');
        assert.deepEqual(Array.from(daten.slice(8, 12)), [-1, 1, -1, -1], 'Blau-Ebene');
    });

    it('die Mitte der Messwerte lässt Ausreißer nicht zählen', () => {
        assert.equal(mitte([9, 8, 200, 7, 10]), 9);
        assert.equal(mitte([600]), 600);
    });

    it('für Robust Video Matting reichen die Werte von 0 bis 1', () => {
        const daten = nachTensor(new Uint8ClampedArray([0, 255, 51, 255]), 1, 1, 0);
        assert.deepEqual(Array.from(daten, (wert) => Math.round(wert * 1000) / 1000), [0, 1, 0.2]);
    });

    it('ein mittleres Grau wird fast genau null', () => {
        const daten = nachTensor(new Uint8ClampedArray([128, 128, 128, 255]), 1, 1);
        for (const wert of daten) assert.ok(Math.abs(wert) < 0.004);
    });
});

describe('Aussetzer überbrücken', () => {
    const roh = (wert, bereich) => ({ werte: new Float32Array(300).fill(wert), breite: 20, hoehe: 15, bereich, dauerMs: 7 });

    it('bricht die Fläche plötzlich ein, gilt das letzte gute Ergebnis, mit der neuen Zeit', () => {
        const bruecke = createUeberbrueckung();
        const gutes = roh(0.8);
        assert.equal(bruecke.pruefe(gutes), gutes);
        const ersatz = bruecke.pruefe({ ...roh(0.1), dauerMs: 9 });
        assert.equal(ersatz.werte, gutes.werte);
        assert.equal(ersatz.dauerMs, 9);
        assert.equal(bruecke.ausgesetzt, 1);
    });

    it('wer wirklich gegangen ist, verschwindet nach der erlaubten Zahl von Bildern', () => {
        const bruecke = createUeberbrueckung();
        bruecke.pruefe(roh(0.8));
        const leer = roh(0);
        for (let i = 0; i < 5; i += 1) assert.notEqual(bruecke.pruefe(leer, 5), leer);
        assert.equal(bruecke.pruefe(leer, 5), leer);
        assert.equal(bruecke.pruefe(leer, 5), leer, 'und bleibt weg');
    });

    it('kleine Änderungen und 0 erlaubte Bilder gehen durch', () => {
        const bruecke = createUeberbrueckung();
        bruecke.pruefe(roh(0.8));
        const kleiner = roh(0.5);
        assert.equal(bruecke.pruefe(kleiner), kleiner);
        const leer = roh(0);
        assert.equal(bruecke.pruefe(leer, 0), leer);
    });

    it('ein neuer Ausschnitt ist kein Aussetzer: gezählt wird die Fläche im ganzen Bild', () => {
        const bruecke = createUeberbrueckung();
        bruecke.pruefe(roh(0.8, [0, 0, 0.5, 0.5]));
        const weit = roh(0.2, [0, 0, 1, 1]);
        assert.equal(bruecke.pruefe(weit), weit);
    });
});

describe('Regler der Feineinstellung', () => {
    const werte = (regler, bogen = [0.1, 0.65]) => reglerWerte(parseTuning(regler), bogen);

    it('in der Mitte gelten die Schwellen des Motors', () => {
        assert.deepEqual(werte({ person: 50 }).bogen, [0.1, 0.65]);
        assert.deepEqual(werte({ person: 50 }, undefined).bogen, [0.1, 0.65]);
    });

    it('„Im Zweifel zur Person" senkt die Schwellen, das Gegenteil hebt sie, immer geordnet', () => {
        for (const bogen of [[0, 1], [0.1, 0.65], [0.1, 0.9]]) {
            let zuvor = [Infinity, Infinity];
            for (let person = 0; person <= 100; person += 10) {
                const { bogen: [von, bis], schutz } = werte({ person }, bogen);
                assert.ok(von >= 0 && bis <= 1 && bis - von >= 0.099, `${person}: ${von} bis ${bis}`);
                assert.ok(von <= zuvor[0] && bis <= zuvor[1] + 1e-9, `${person} steigt nicht`);
                assert.ok(schutz >= 0 && schutz <= 1);
                zuvor = [von, bis];
            }
        }
    });

    it('mehr „Auf Bewegung reagieren" heißt: schon kleinere Änderungen zählen', () => {
        assert.ok(werte({ bewegung: 100 }).reaktion < werte({ bewegung: 50 }).reaktion);
        assert.ok(Math.abs(werte({ bewegung: 50 }).reaktion - 0.01) < 1e-9);
        assert.equal(werte({ rand: -5 }).zugabe, -5);
        assert.ok(werte({ kante: 0 }).weichheit > 0, 'nie null: sonst teilte die Grafikkarte durch null');
    });
});

describe('Ausschnitt um die Person (MediaPipe)', () => {
    // Ein Feld aus Nullen mit Rechtecken [x, y, Breite, Höhe] voller Person
    const feld = (breite, hoehe, ...rechtecke) => {
        const werte = new Float32Array(breite * hoehe);
        for (const [x, y, b, h] of rechtecke) for (let j = y; j < y + h; j += 1) werte.fill(1, j * breite + x, j * breite + x + b);
        return werte;
    };
    const fast = (ist, soll) => soll.forEach((wert, i) => assert.ok(Math.abs(ist[i] - wert) < 1e-6, `${ist} statt ${soll}`));

    it('Flecken verschwinden, die Person und eine zweite bleiben', () => {
        const werte = saeubern(feld(40, 40, [5, 5, 15, 30], [25, 10, 10, 25], [38, 0, 2, 2]), 40, 40);
        assert.deepEqual(Array.from(werte), Array.from(feld(40, 40, [5, 5, 15, 30], [25, 10, 10, 25])));
    });

    it('eine leere und eine volle Fläche bleiben, wie sie sind', () => {
        assert.ok(saeubern(feld(8, 8), 8, 8).every((wert) => wert === 0));
        assert.ok(saeubern(feld(8, 8, [0, 0, 8, 8]), 8, 8).every((wert) => wert === 1));
    });

    it('der Kasten gilt im ganzen Bild, auch wenn nur ein Ausschnitt gerechnet wurde', () => {
        const werte = feld(10, 10, [2, 4, 5, 6]);
        fast(personenKasten(werte, 10, 10), [0.2, 0.4, 0.7, 1]);
        fast(personenKasten(werte, 10, 10, [0.5, 0, 0.5, 1]), [0.6, 0.4, 0.85, 1]);
        assert.equal(personenKasten(feld(10, 10), 10, 10), null);
    });

    it('legt sich beim ersten Mal gleich um die Person, mit Luft ringsum', () => {
        const kasten = [0.4, 0.2, 0.6, 1];
        assert.ok(istZuGross(GANZES_BILD, kasten));
        const [x, y, b, h] = naechsterAusschnitt(GANZES_BILD, kasten, { zuGross: true });
        assert.ok(x < 0.4 && x > 0.3 && y < 0.2 && y >= 0 && x + b > 0.6 && x + b < 0.7, String([x, y, b, h]));
        assert.ok(Math.abs(y + h - 1) < 1e-6, 'unten bis zum Bildrand');
    });

    it('bleibt stehen, solange die Person hineinpasst: jede Verschiebung ließe den Umriss zittern', () => {
        const ausschnitt = naechsterAusschnitt(GANZES_BILD, [0.4, 0.2, 0.6, 1], { zuGross: true });
        for (const kasten of [[0.41, 0.2, 0.61, 1], [0.39, 0.19, 0.59, 1], [0.4, 0.22, 0.6, 1]]) assert.equal(naechsterAusschnitt(ausschnitt, kasten), ausschnitt);
        assert.equal(istZuGross(ausschnitt, [0.4, 0.2, 0.6, 1]), false);
    });

    it('rückt gleich nach, wenn die Person dem Rand nahe kommt, und bleibt im Bild', () => {
        const [x, y, b, h] = naechsterAusschnitt([0.3, 0.1, 0.4, 0.9], [0.3, 0.2, 0.6, 1]);
        assert.ok(x < 0.27, `links ${x}`);
        assert.ok(x >= 0 && y >= 0 && x + b <= 1 && y + h <= 1 + 1e-9);
    });

    it('ohne Person gilt wieder das ganze Bild', () => {
        assert.deepEqual(naechsterAusschnitt([0.3, 0.1, 0.4, 0.9], null), [0, 0, 1, 1]);
    });
});

describe('Dateien für die starke Stufe', () => {
    it('das Modell MODNet liegt im Repository, in der geprüften Fassung', () => {
        // Herkunft und Prüfwert: public/hintergrund/QUELLEN.md
        const bytes = fs.readFileSync(path.join(rootDir, 'public', 'hintergrund', 'modnet_fp32.onnx'));
        assert.equal(bytes.length, 25_888_640);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9');
    });

    it('das feine Modell von MediaPipe liegt im Repository, in der geprüften Fassung', () => {
        const bytes = fs.readFileSync(path.join(rootDir, 'public', 'hintergrund', 'selfie_multiclass.tflite'));
        assert.equal(bytes.length, 16_371_837);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0');
    });

    it('die Rechenbibliothek steht genau in der Fassung 1.22.0 (neuere rechnen das Modell falsch)', () => {
        const paket = JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules', 'onnxruntime-web', 'package.json'), 'utf8'));
        assert.equal(paket.version, '1.22.0');
        assert.equal(JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).devDependencies['onnxruntime-web'], '1.22.0', 'ohne Spielraum');
    });

    it('liefert Modell und Rechenbibliothek vom eigenen Server aus', async (context) => {
        if (!fs.existsSync(path.join(rootDir, 'public', 'hintergrund', 'ort', 'ort.webgpu.min.mjs'))) return context.skip('erst nach npm run build vorhanden');

        const running = await startTestServer();
        try {
            for (const [url, typ] of [
                ['/hintergrund/ort/ort.webgpu.min.mjs', /javascript/],
                ['/hintergrund/ort/ort-wasm-simd-threaded.jsep.mjs', /javascript/],
                ['/hintergrund/ort/ort-wasm-simd-threaded.jsep.wasm', /application\/wasm/],
                ['/hintergrund/modnet_fp32.onnx', /application\/octet-stream/],
                ['/hintergrund/selfie_multiclass.tflite', /application\/octet-stream/],
            ]) {
                const antwort = await running.call('GET', url);
                assert.equal(antwort.status, 200, url);
                assert.match(antwort.headers.get('content-type'), typ, url);
            }
        } finally {
            await running.close();
        }
    });
});

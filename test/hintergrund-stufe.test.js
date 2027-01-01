import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AUTO, KURZTEST_GRENZE, STUFEN, createAnpassung, istEchteGrafikkarte, modnetGroesse, parseWunsch, waehleStufe } from '../src/client/hintergrund/stufe.js';
import { nachTensor } from '../src/client/hintergrund/modnet.js';
import { GANZES_BILD, naechsterAusschnitt, personenKasten, saeubern } from '../src/client/hintergrund/mediapipe.js';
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

    it('ein mittleres Grau wird fast genau null', () => {
        const daten = nachTensor(new Uint8ClampedArray([128, 128, 128, 255]), 1, 1);
        for (const wert of daten) assert.ok(Math.abs(wert) < 0.004);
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

    it('zieht sich langsam um die Person zusammen und bleibt dann ruhig', () => {
        const kasten = [0.4, 0.2, 0.7, 1];
        let ausschnitt = [...GANZES_BILD];
        const erster = naechsterAusschnitt(ausschnitt, kasten);
        assert.ok(erster[0] > 0 && erster[0] < 0.05, 'nicht mit einem Sprung');
        for (let i = 0; i < 100; i += 1) ausschnitt = naechsterAusschnitt(ausschnitt, kasten);
        const [x, y, b, h] = ausschnitt;
        assert.ok(x < 0.4 && x > 0.3 && y < 0.2 && x + b > 0.7 && x + b < 0.8, String(ausschnitt));
        assert.ok(Math.abs(y + h - 1) < 1e-6, 'unten bis zum Bildrand');
    });

    it('wächst sofort, wenn die Person an den Rand stößt, und bleibt im Bild', () => {
        const [x, y, b, h] = naechsterAusschnitt([0.3, 0.1, 0.4, 0.9], [0.3, 0.2, 0.6, 1]);
        assert.ok(x < 0.25, `links ${x}`);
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

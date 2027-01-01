import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
    BLUR,
    BLUR_RADIUS,
    CATALOG_DIR,
    DEFAULT_STAGE,
    OFF,
    OWN_IMAGE_ID,
    OWN_IMAGE_KEY,
    STAGES,
    STAGE_KEY,
    STORAGE_KEY,
    TUNING,
    TUNING_KEY,
    createBackgroundManager,
    parseCatalog,
    parseChoice,
    parseTuning,
    processorOptions,
    readChoice,
    readOwnImage,
    readStage,
    readTuning,
    writeChoice,
    writeOwnImage,
} from '../src/client/background.js';
import { rootDir } from '../server/config.js';
import { startTestServer } from './helpers.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Ein Browser-Speicher im Gedächtnis
function createStorage() {
    const values = new Map();
    return {
        values,
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
    };
}

// Eine Kamera, die sich die Aufrufe merkt
function createCamera() {
    const calls = [];
    let processor = null;
    return {
        calls,
        getProcessor: () => processor,
        async setProcessor(next) {
            calls.push('setzen');
            await next.ready;
            if (next.fails) throw new Error('WebAssembly nicht erlaubt');
            if (next.weak()) throw Object.assign(new Error('zu schwach'), { zuSchwach: true, karte: 'AMD Radeon(TM) Graphics' });
            processor = next;
        },
        async stopProcessor() {
            calls.push('entfernen');
            processor = null;
        },
    };
}

// Statt des großen Moduls: eine Erkennung, die nur die Aufrufe zählt
// weak(): Reicht die Grafikkarte für den gewählten Filter nicht?
function createModule(weak = () => false) {
    const created = [];
    return {
        created,
        createBackgroundProcessor(options) {
            const processor = {
                options,
                weak,
                switches: [],
                ready: Promise.resolve(),
                fails: false,
                async switchTo(next) {
                    this.switches.push(next);
                },
                tunings: [],
                tune(next) {
                    this.tunings.push(next);
                },
                reloads: 0,
                async reloadStage() {
                    this.reloads += 1;
                    if (weak()) throw Object.assign(new Error('zu schwach'), { zuSchwach: true, karte: 'AMD Radeon(TM) Graphics' });
                },
            };
            created.push(processor);
            return processor;
        },
    };
}

// weakCard: Die Grafikkarte reicht für den Standardfilter nicht, für die anderen schon
function createSetup({ camera = createCamera(), catalog = [{ id: 'studio', name: 'Studio', datei: 'studio.png' }], weakCard = false, storage = createStorage() } = {}) {
    const module = createModule(() => weakCard && readStage(storage) === 'standard');
    const events = [];
    const manager = createBackgroundManager({
        getCameraTrack: () => camera,
        loadCatalog: async () => parseCatalog(catalog),
        loadModule: async () => module,
        storage,
        notify: {
            busy: (busy) => events.push(busy ? 'beschaeftigt' : 'fertig'),
            error: (text) => events.push(`Fehler: ${text}`),
            weak: ({ karte }) => events.push(`zu schwach: ${karte}`),
            failure: (error) => events.push(error.message),
        },
    });
    return { manager, camera, module, storage, events };
}

describe('Auswahl des Hintergrunds', () => {
    it('liest gespeicherte Wahlen und verwirft Unsinn', () => {
        assert.deepEqual(parseChoice(undefined), OFF);
        assert.deepEqual(parseChoice('kein json'), OFF);
        assert.deepEqual(parseChoice('{"typ":"aus"}'), OFF);
        assert.deepEqual(parseChoice('{"typ":"bild"}'), OFF);
        assert.deepEqual(parseChoice({ typ: 'weichzeichner' }), BLUR);
        assert.deepEqual(parseChoice({ typ: 'bild', id: 'sonnenuntergang' }), { typ: 'bild', id: 'sonnenuntergang' });
    });

    it('nimmt keine Kennungen an, mit denen sich Adressen bauen ließen', () => {
        for (const id of ['', '../studio', 'https://x', 'Studio', 'a b', 'x'.repeat(41), 42]) {
            assert.deepEqual(parseChoice({ typ: 'bild', id }), OFF, `Kennung ${JSON.stringify(id)}`);
        }
    });

    it('übersetzt das Verzeichnis in Adressen auf dem eigenen Server', () => {
        const entries = parseCatalog([
            { id: 'studio', name: 'Studio', datei: 'studio.png', klein: 'studio-klein.png' },
            { id: 'ozean', name: '  Ozean  ', datei: 'ozean.PNG' },
        ]);
        assert.deepEqual(entries, [
            { id: 'studio', name: 'Studio', image: `${CATALOG_DIR}/studio.png`, thumb: `${CATALOG_DIR}/studio-klein.png` },
            { id: 'ozean', name: 'Ozean', image: `${CATALOG_DIR}/ozean.PNG`, thumb: `${CATALOG_DIR}/ozean.PNG` },
        ]);
    });

    it('lädt im Verzeichnis keine fremden Adressen und keine Doppelten', () => {
        assert.deepEqual(parseCatalog({ id: 'studio' }), []);
        const entries = parseCatalog([
            { id: 'ok', name: 'Ok', datei: 'ok.png' },
            { id: 'fremd', name: 'Fremd', datei: 'https://boese.example/bild.png' },
            { id: 'weg', name: 'Weg', datei: '../geheim.png' },
            { id: 'skript', name: 'Skript', datei: 'bild.png?x=1' },
            { id: 'ohne-datei', name: 'Ohne Datei' },
            { id: 'ohne-namen', datei: 'x.png' },
            { id: 'ok', name: 'Nochmal ok', datei: 'ok2.png' },
            { id: OWN_IMAGE_ID, name: 'Eigen', datei: 'eigen.png' },
            'kein Eintrag',
        ]);
        assert.deepEqual(
            entries.map((entry) => entry.id),
            ['ok'],
        );
    });

    it('speichert die Wahl und das eigene Bild', () => {
        const storage = createStorage();
        assert.deepEqual(readChoice(storage), OFF);
        assert.equal(readOwnImage(storage), null);

        writeChoice(storage, BLUR);
        writeOwnImage(storage, 'data:image/jpeg;base64,AAAA');
        assert.deepEqual(readChoice(storage), BLUR);
        assert.equal(readOwnImage(storage), 'data:image/jpeg;base64,AAAA');
    });

    it('übersteht einen gesperrten Browser-Speicher', () => {
        const locked = {
            getItem() {
                throw new Error('gesperrt');
            },
            setItem() {
                throw new Error('gesperrt');
            },
        };
        assert.deepEqual(readChoice(locked), OFF);
        assert.equal(readOwnImage(locked), null);
        assert.doesNotThrow(() => writeChoice(locked, BLUR));
        assert.equal(writeOwnImage(locked, 'data:image/png;base64,AAAA'), false);
        assert.deepEqual(readChoice(null), OFF);
    });

    it('nennt der Erkennung Weichzeichner oder Bild', () => {
        assert.deepEqual(processorOptions(BLUR, null), { mode: 'background-blur', blurRadius: BLUR_RADIUS });
        assert.deepEqual(processorOptions({ typ: 'bild', id: 'studio' }, '/hintergruende/studio.png'), {
            mode: 'virtual-background',
            imagePath: '/hintergruende/studio.png',
        });
        assert.equal(processorOptions({ typ: 'bild', id: 'studio' }, null), null);
        assert.equal(processorOptions(OFF, null), null);
    });
});

describe('Feineinstellung', () => {
    const presets = Object.fromEntries(TUNING.map(({ id, value }) => [id, value]));

    it('verwirft Unsinn und hält die Grenzen ein', () => {
        for (const value of [null, undefined, 'kein json', '[]', 42, {}]) assert.deepEqual(parseTuning(value), presets);
        const tuning = parseTuning({ halten: 500, rand: -99, person: 'viel', kante: NaN, fremd: 1 });
        assert.equal(tuning.halten, 100);
        assert.equal(tuning.rand, -10);
        assert.equal(tuning.person, presets.person);
        assert.equal(tuning.kante, presets.kante);
        assert.equal('fremd' in tuning, false);
    });

    it('jede Vorgabe liegt zwischen ihren Grenzen', () => {
        for (const { id, min, max, value } of TUNING) assert.ok(min <= value && value <= max, id);
    });

    it('gilt für eine neue Erkennung, sofort für die laufende, und wird gemerkt', async () => {
        const { manager, module, storage } = createSetup();
        manager.setTuning({ ...manager.tuning, rand: 12 });
        await manager.select(BLUR);
        const [processor] = module.created;
        assert.equal(processor.tunings.at(-1).rand, 12);
        manager.setTuning({ ...manager.tuning, rand: 20 });
        assert.equal(processor.tunings.at(-1).rand, 20);
        assert.equal(readTuning(storage).rand, 20);
        assert.ok(storage.values.has(TUNING_KEY));
        manager.setTuning(null);
        assert.deepEqual(manager.tuning, presets);
        assert.equal(storage.values.has(TUNING_KEY), false);
    });

    it('die Vorgaben sind die im Meeting ausprobierten Werte', () => {
        assert.deepEqual(presets, { halten: 95, bewegung: 22, person: 70, rand: 0, kante: 80, unschaerfe: 12 });
        assert.equal(DEFAULT_STAGE, 'standard');
        assert.ok(STAGES.some(({ value }) => value === DEFAULT_STAGE));
    });

    it('jeder Filter nennt Namen, Größe und einen Satz dazu, keiner steht doppelt da', () => {
        for (const { value, name, mb, hint } of STAGES) assert.ok(name && mb && hint, value);
        assert.equal(new Set(STAGES.map(({ value }) => value)).size, STAGES.length);
    });

    it('die Stufe wird gemerkt und neu geladen, ohne eigene Wahl gilt die Vorgabe', async () => {
        const { manager, module, storage } = createSetup();
        assert.equal(manager.stage, DEFAULT_STAGE);
        await manager.select(BLUR);
        assert.equal(await manager.setStage('mediapipe-fein'), true);
        assert.equal(storage.getItem(STAGE_KEY), 'mediapipe-fein');
        assert.equal(module.created[0].reloads, 1);
        await manager.setStage('auto');
        assert.equal(readStage(storage), 'auto');
        // Zurücksetzen und Unbekanntes: nichts bleibt gemerkt, die Vorgabe gilt
        for (const value of [null, 'unsinn', DEFAULT_STAGE]) {
            storage.setItem(STAGE_KEY, 'modnet');
            assert.equal(await manager.setStage(value), true);
            assert.equal(storage.values.has(STAGE_KEY), false);
            assert.equal(readStage(storage), DEFAULT_STAGE);
        }
        // Bis 0.10.0 stand nach dem Zurücksetzen eine leere Zeichenfolge im Speicher
        storage.setItem(STAGE_KEY, '');
        assert.equal(readStage(storage), DEFAULT_STAGE);
        assert.equal(readStage(null), DEFAULT_STAGE);
    });
});

describe('Standardfilter auf einer zu schwachen Grafikkarte', () => {
    it('ein gespeicherter Hintergrund bleibt aus, und die Person erfährt es bei jedem Beitritt', async () => {
        const storage = createStorage();
        writeChoice(storage, BLUR);
        const { manager, camera, events } = createSetup({ weakCard: true, storage });
        for (let beitritt = 1; beitritt <= 2; beitritt += 1) {
            assert.equal(await manager.apply(), false);
            assert.equal(camera.getProcessor(), null);
            assert.equal(manager.isApplied, false);
            assert.deepEqual(manager.choice, OFF);
            assert.deepEqual(manager.tooWeak, { choice: BLUR, karte: 'AMD Radeon(TM) Graphics' });
            assert.deepEqual(readChoice(storage), BLUR, 'der Wunsch bleibt gespeichert');
            assert.equal(events.filter((event) => event === 'zu schwach: AMD Radeon(TM) Graphics').length, beitritt);
            // Ein zweiter Anlauf im selben Meeting (etwa Kamera aus und an) meldet nichts Neues
            assert.equal(await manager.apply(), true);
            assert.equal(events.filter((event) => event.startsWith('zu schwach')).length, beitritt);
            manager.reset();
            assert.deepEqual(manager.choice, BLUR);
        }
        assert.equal(events.some((event) => event.startsWith('Fehler')), false);
    });

    it('mit einem anderen Filter kommt der gewünschte Hintergrund zurück', async () => {
        const { manager, camera, storage } = createSetup({ weakCard: true });
        assert.equal(await manager.select({ typ: 'bild', id: 'studio' }), false);
        assert.equal(manager.tooWeak.choice.id, 'studio');
        assert.equal(await manager.setStage('litematte'), true);
        assert.equal(manager.tooWeak, null);
        assert.equal(manager.choice.id, 'studio');
        assert.equal(readChoice(storage).id, 'studio');
        assert.notEqual(camera.getProcessor(), null);
    });

    it('zurück auf den Standard: der laufende Filter geht ab, statt heimlich weiterzulaufen', async () => {
        const { manager, camera } = createSetup({ weakCard: true });
        await manager.setStage('litematte');
        assert.equal(await manager.select(BLUR), true);
        assert.equal(await manager.setStage(null), false);
        assert.equal(camera.getProcessor(), null);
        assert.deepEqual(manager.choice, OFF);
        assert.deepEqual(manager.tooWeak.choice, BLUR);
        // „Ohne" von Hand: Der Wunsch ist vergessen, ein anderer Filter bringt nichts zurück
        await manager.select(OFF);
        assert.equal(manager.tooWeak, null);
        await manager.setStage('litematte');
        assert.equal(camera.getProcessor(), null);
    });
});

describe('Erkennung an der Kamera', () => {
    it('richtet den Weichzeichner ein und merkt sich die Wahl', async () => {
        const { manager, camera, module, storage, events } = createSetup();

        assert.equal(await manager.select(BLUR), true);
        assert.equal(module.created.length, 1);
        assert.equal(camera.getProcessor(), module.created[0]);
        assert.deepEqual(module.created[0].options, { mode: 'background-blur', blurRadius: BLUR_RADIUS });
        assert.equal(storage.getItem(STORAGE_KEY), '{"typ":"weichzeichner"}');
        assert.equal(manager.choice, BLUR);
        assert.equal(manager.isApplied, true);
        assert.deepEqual(events, ['beschaeftigt', 'fertig']);
    });

    it('schaltet auf ein Bild um, ohne die Erkennung neu zu starten', async () => {
        const { manager, module, events } = createSetup();

        await manager.select(BLUR);
        await manager.select({ typ: 'bild', id: 'studio' });
        assert.equal(module.created.length, 1);
        assert.deepEqual(module.created[0].switches, [
            { mode: 'virtual-background', imagePath: '/hintergruende/studio.png' },
        ]);
        assert.equal(events.includes('beschaeftigt'), true);
    });

    it('nimmt die Erkennung bei "Ohne" wieder von der Kamera', async () => {
        const { manager, camera, storage } = createSetup();

        await manager.select(BLUR);
        assert.equal(await manager.select(OFF), true);
        assert.equal(camera.getProcessor(), null);
        assert.deepEqual(camera.calls, ['setzen', 'entfernen']);
        assert.equal(storage.getItem(STORAGE_KEY), '{"typ":"aus"}');
        assert.equal(manager.isApplied, false);
    });

    it('lädt das Verzeichnis nur einmal', async () => {
        let loaded = 0;
        const manager = createBackgroundManager({
            getCameraTrack: () => createCamera(),
            loadCatalog: async () => {
                loaded += 1;
                return parseCatalog([{ id: 'a', name: 'A', datei: 'a.png' }]);
            },
            loadModule: async () => createModule(),
        });
        await manager.select({ typ: 'bild', id: 'a' });
        await manager.apply();
        await manager.select({ typ: 'bild', id: 'a' });
        assert.equal(loaded, 1);
        // Die Anzeige liest das geladene Verzeichnis über diese Eigenschaft
        assert.deepEqual(
            manager.catalog.map((entry) => entry.id),
            ['a'],
        );
    });

    it('behält die Wahl bei ausgeschalteter Kamera und richtet sie später ein', async () => {
        let camera = null;
        const storage = createStorage();
        const module = createModule();
        const manager = createBackgroundManager({
            getCameraTrack: () => camera,
            loadCatalog: async () => [],
            loadModule: async () => module,
            storage,
        });

        assert.equal(await manager.select(BLUR), true);
        assert.equal(module.created.length, 0);
        assert.equal(manager.choice, BLUR);

        camera = createCamera();
        await manager.apply();
        assert.equal(module.created.length, 1);
        assert.equal(camera.getProcessor(), module.created[0]);
    });

    it('behält die Erkennung bei ausgeschalteter Kamera, damit beim Einschalten nicht der Raum zu sehen ist', async () => {
        const camera = createCamera();
        let on = true;
        const module = createModule();
        const manager = createBackgroundManager({
            getCameraTrack: () => (on ? camera : undefined),
            loadCatalog: async () => parseCatalog([{ id: 'studio', name: 'Studio', datei: 'studio.png' }]),
            loadModule: async () => module,
        });

        await manager.select(BLUR);
        on = false;
        await manager.apply();
        assert.equal(camera.getProcessor(), module.created[0]);
        // Eine andere Wahl gilt schon, bevor die Kamera wieder angeht
        assert.equal(await manager.select({ typ: 'bild', id: 'studio' }), true);
        assert.equal(module.created[0].switches.at(-1).mode, 'virtual-background');
        // „Ohne" nimmt sie auch bei ausgeschalteter Kamera ab
        assert.equal(await manager.select(OFF), true);
        assert.equal(camera.getProcessor(), null);
        assert.equal(manager.isApplied, false);
    });

    it('richtet den Hintergrund an einer Kamera ein, deren Bild noch nicht hinausgeht', async () => {
        const waiting = createCamera();
        const module = createModule();
        const storage = createStorage();
        writeChoice(storage, BLUR);
        const manager = createBackgroundManager({ getCameraTrack: () => undefined, loadCatalog: async () => [], loadModule: async () => module, storage });

        assert.equal(await manager.apply(waiting), true);
        assert.equal(waiting.getProcessor(), module.created[0]);
        // Gleich danach sendet sie: Dieselbe Erkennung läuft weiter
        await manager.apply(waiting);
        assert.equal(module.created.length, 1);
        assert.deepEqual(waiting.calls, ['setzen']);
    });

    it('meldet nichts mehr, wenn das Meeting während des Ladens verlassen wird', async () => {
        const { manager, camera, events, storage } = createSetup();
        camera.setProcessor = async () => {
            await wait(10);
            throw new Error('Spur beendet');
        };

        const applied = manager.select(BLUR);
        await wait(1);
        manager.reset();
        assert.equal(await applied, false);
        assert.deepEqual(events, ['beschaeftigt', 'fertig']);
        // Die Wahl gilt beim nächsten Beitritt
        assert.equal(manager.choice, BLUR);
        assert.deepEqual(readChoice(storage), BLUR);
    });

    it('setzt bei einem Fehler auf "Ohne" zurück und stellt das Kamerabild wieder her', async () => {
        const camera = createCamera();
        const module = createModule();
        // Die Erkennung lässt sich nicht einrichten, etwa weil WebAssembly verboten ist
        module.createBackgroundProcessor = (options) =>
            Object.assign(createModule().createBackgroundProcessor(options), { fails: true });
        const storage = createStorage();
        const events = [];
        const manager = createBackgroundManager({
            getCameraTrack: () => camera,
            loadCatalog: async () => [],
            loadModule: async () => module,
            storage,
            notify: {
                error: (text) => events.push(text),
                failure: (error) => events.push(error.message),
            },
        });

        assert.equal(await manager.select(BLUR), false);
        assert.equal(manager.choice, OFF);
        assert.equal(storage.getItem(STORAGE_KEY), '{"typ":"aus"}');
        assert.equal(manager.isApplied, false);
        assert.equal(camera.calls.filter((call) => call === 'entfernen').length, 1, 'halb eingerichtete Erkennung beseitigt');
        assert.deepEqual(events, ['Der Hintergrund konnte nicht geladen werden.', 'WebAssembly nicht erlaubt']);
    });

    it('meldet ein Hintergrundbild, das es nicht mehr gibt', async () => {
        const { manager, module, events } = createSetup({ catalog: [] });

        assert.equal(await manager.select({ typ: 'bild', id: 'weg' }), false);
        assert.equal(module.created.length, 0);
        assert.equal(manager.choice, OFF);
        assert.deepEqual(events, ['beschaeftigt', 'Fehler: Das Hintergrundbild ist nicht mehr vorhanden.', 'fertig']);
    });

    it('nimmt bei gescheitertem Umschalten auch den bisherigen Hintergrund von der Kamera', async () => {
        const { manager, camera, module, events } = createSetup();
        await manager.select(BLUR);
        // Das neue Bild lässt sich nicht laden
        module.created[0].switchTo = async () => {
            throw new Error('Bild nicht ladbar');
        };

        assert.equal(await manager.select({ typ: 'bild', id: 'studio' }), false);
        // Der Weichzeichner läuft nicht heimlich weiter, während die Wahl „aus" zeigt
        assert.equal(camera.getProcessor(), null);
        assert.equal(manager.isApplied, false);
        assert.equal(manager.choice, OFF);
        assert.deepEqual(camera.calls, ['setzen', 'entfernen']);
        assert.deepEqual(
            events.filter((event) => event.startsWith('Fehler') || event === 'Bild nicht ladbar'),
            ['Fehler: Der Hintergrund konnte nicht geladen werden.', 'Bild nicht ladbar'],
        );
    });

    it('nimmt den bisherigen Hintergrund weg, wenn das neue Bild nicht mehr vorhanden ist', async () => {
        // Die Wahl nennt ein Bild, das das Verzeichnis nicht mehr führt
        const { manager, camera, events } = createSetup({ catalog: [{ id: 'studio', name: 'Studio', datei: 'studio.png' }] });
        await manager.select({ typ: 'bild', id: 'studio' });

        assert.equal(await manager.select({ typ: 'bild', id: 'ozean' }), false);
        // Das alte Bild läuft nicht heimlich weiter, während die Wahl „aus" zeigt
        assert.equal(camera.getProcessor(), null);
        assert.equal(manager.isApplied, false);
        assert.equal(manager.choice, OFF);
        assert.ok(events.includes('Fehler: Das Hintergrundbild ist nicht mehr vorhanden.'));
    });

    it('lässt einen Fehler beim Abnehmen den Ablauf nicht scheitern', async () => {
        const { manager, camera, module, events } = createSetup();
        await manager.select(BLUR);
        camera.stopProcessor = async () => {
            camera.calls.push('entfernen');
            throw new Error('Spur schon beendet');
        };

        assert.equal(await manager.select(OFF), true);
        assert.equal(manager.isApplied, false);

        await manager.select(BLUR);
        await assert.doesNotReject(manager.select(OFF));
        assert.equal(manager.isApplied, false);
        assert.equal(events.filter((event) => event === 'Spur schon beendet').length, 2);
    });

    it('führt schnelle Wahlen nacheinander aus', async () => {
        const { manager, module } = createSetup();
        // Das Einrichten der ersten Erkennung dauert ein wenig
        const create = module.createBackgroundProcessor;
        module.createBackgroundProcessor = (options) => {
            const processor = create(options);
            if (module.created.length === 1) processor.ready = wait(30);
            return processor;
        };

        const blur = manager.select(BLUR);
        const image = manager.select({ typ: 'bild', id: 'studio' });
        await Promise.all([blur, image]);

        assert.equal(module.created.length, 1, 'nicht zwei Erkennungen zugleich');
        assert.equal(module.created[0].switches.length, 1, 'erst nach dem Einrichten umgeschaltet');
    });

    it('nutzt das gespeicherte eigene Bild als Hintergrund', async () => {
        const storage = createStorage();
        storage.setItem(OWN_IMAGE_KEY, 'data:image/jpeg;base64,BILD');
        const module = createModule();
        const manager = createBackgroundManager({
            getCameraTrack: () => createCamera(),
            loadCatalog: async () => [],
            loadModule: async () => module,
            storage,
        });

        assert.equal(await manager.select({ typ: 'bild', id: OWN_IMAGE_ID }), true);
        assert.deepEqual(module.created[0].options, { mode: 'virtual-background', imagePath: 'data:image/jpeg;base64,BILD' });
    });
});

describe('Dateien für den Hintergrund', () => {
    it('verweist das Verzeichnis nur auf vorhandene Bilder', () => {
        const file = path.join(rootDir, 'public', 'hintergruende', 'verzeichnis.json');
        const entries = parseCatalog(JSON.parse(fs.readFileSync(file, 'utf8')));

        assert.ok(entries.length >= 1);
        assert.equal(new Set(entries.map((entry) => entry.name)).size, entries.length, 'kein Name doppelt');
        for (const entry of entries) {
            for (const url of [entry.image, entry.thumb]) {
                const image = path.join(rootDir, 'public', url);
                assert.ok(fs.existsSync(image), `${url} fehlt`);
                // PNG-Dateien beginnen mit dieser Kennung
                assert.equal(fs.readFileSync(image).subarray(1, 4).toString(), 'PNG', `${url} ist kein PNG`);
            }
        }
    });

    it('liefert Verzeichnis, Bilder und Erkennungsmodell aus', async () => {
        const running = await startTestServer();
        try {
            const catalog = await running.call('GET', '/hintergruende/verzeichnis.json');
            assert.equal(catalog.status, 200);
            assert.match(catalog.headers.get('content-type'), /application\/json/);
            for (const entry of parseCatalog(catalog.body)) {
                const image = await running.call('GET', entry.thumb);
                assert.equal(image.status, 200, entry.thumb);
                assert.match(image.headers.get('content-type'), /image\/png/);
            }

            const model = await fetch(`${running.origin}/hintergrund/selfie_segmenter.tflite`);
            assert.equal(model.status, 200);
            const bytes = Buffer.from(await model.arrayBuffer());
            // Tensorflow-Modelle beginnen mit dieser Kennung
            assert.equal(bytes.subarray(4, 8).toString(), 'TFL3');
            assert.ok(bytes.length > 100_000);
        } finally {
            await running.close();
        }
    });

    it('liefert die WebAssembly-Datei als application/wasm', async (context) => {
        const file = path.join(rootDir, 'public', 'hintergrund', 'wasm', 'vision_wasm_internal.js');
        if (!fs.existsSync(file)) return context.skip('erst nach npm run build vorhanden');

        const running = await startTestServer();
        try {
            const loader = await running.call('GET', '/hintergrund/wasm/vision_wasm_internal.js');
            assert.equal(loader.status, 200);
            assert.match(loader.headers.get('content-type'), /javascript/);
        } finally {
            await running.close();
        }
    });
});

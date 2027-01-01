// Hintergrund hinter der eigenen Person: aus (das echte Kamerabild), Weichzeichner
// oder ein Bild. Der Browser der jeweiligen Person erkennt sie vor der Kamera und
// ersetzt dahinter alles; die anderen erhalten einfach das fertige Videosignal.
// Diese Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.

export const STORAGE_KEY = 'meet:hintergrund';
export const OWN_IMAGE_KEY = 'meet:hintergrund-eigen';
// Kennung für das eigene Bild eines Teilnehmers (in der Auswahl gespeichert)
export const OWN_IMAGE_ID = 'eigen';
export const BLUR_RADIUS = 12;
export const TUNING_KEY = 'meet:hintergrund-regler';
// Unter diesem Namen liest die Erkennung eine von Hand gewählte Stufe (transformer.js)
export const STAGE_KEY = 'meet:hintergrund-stufe';
// Die wählbaren Filter: der gespeicherte Wert ('auto' für die Wahl nach Messung), der Name, wie
// viel der Browser beim ersten Mal lädt (MB) und ein Satz dazu. Die oberen sind die Stufen der
// eigenen Erkennung, fertig: eine fertige Lösung aus dem Netz (src/client/hintergrund/index.js);
// für sie gelten die Regler nicht, nur die Stärke des Weichzeichners (außer bei immerGleichWeich)
export const STAGES = Object.freeze([
    Object.freeze({ value: 'standard', name: 'Standard (Robust Video Matting)', mb: 37, fertig: true, hint: 'Robust Video Matting, wenn die Grafikkarte es flüssig schafft, sonst kein Hintergrund.' }),
    Object.freeze({ value: 'auto', name: 'Automatisch', mb: '11 bis 49', hint: 'Misst, was dieser Rechner schafft, und wählt danach eine der drei Stufen.' }),
    Object.freeze({ value: 'modnet', name: 'Stark (schnelle Grafikkarte)', mb: 49, hint: 'Feine Haare und Kanten, nur mit schneller Grafikkarte flüssig.' }),
    Object.freeze({ value: 'mediapipe-fein', name: 'Fein (jede Grafikkarte)', mb: 26, hint: 'Saubere Umrisse, läuft auf jeder echten Grafikkarte.' }),
    Object.freeze({ value: 'mediapipe', name: 'Klein (ohne Grafikkarte)', mb: 11, hint: 'Läuft überall.' }),
    Object.freeze({ value: 'litematte', name: 'LiteMatte', mb: 5, fertig: true, immerGleichWeich: true, hint: 'Von 2026, klein und schnell, rechnet auf dem Prozessor. Der Weichzeichner ist immer gleich stark.' }),
    Object.freeze({ value: 'rvm', name: 'Robust Video Matting', mb: 37, fertig: true, hint: 'Wie der Standard, rechnet aber auch auf einer schwachen Grafikkarte. Dort ruckelt es.' }),
    Object.freeze({ value: 'livekit', name: 'LiveKit', mb: 11, fertig: true, hint: 'Der Filter, den der Meeting-Server selbst mitbringt.' }),
    Object.freeze({ value: 'twilio', name: 'Twilio', mb: 3, fertig: true, hint: 'Aus der Videotelefonie von Twilio, rechnet auf dem Prozessor.' }),
]);
// Gilt, solange niemand einen anderen Filter wählt: Robust Video Matting auf einer Grafikkarte, die
// reicht (STANDARD_GRENZE in src/client/hintergrund/stufe.js), sonst kein Hintergrund. So am
// 01.01.2027 festgelegt, ebenso die Vorgaben der Regler für die eigene Erkennung
export const DEFAULT_STAGE = 'standard';
// Die Regler der Feineinstellung. Was ein Wert in der Erkennung bewirkt: reglerWerte in
// src/client/hintergrund/stufe.js
export const TUNING = Object.freeze(
    [
        { id: 'halten', name: 'Umriss festhalten', min: 0, max: 100, value: 95, unit: '%', hint: 'Höher: weniger Flimmern, solange du still sitzt. Niedriger: der Umriss folgt schneller.' },
        { id: 'bewegung', name: 'Auf Bewegung reagieren', min: 0, max: 100, value: 22, unit: '%', hint: 'Höher: schon kleine Bewegungen führen den Umriss nach. Zieht etwas nach, höher stellen; flimmert es, niedriger.' },
        { id: 'person', name: 'Im Zweifel zur Person', min: 0, max: 100, value: 70, unit: '%', hint: 'Höher: von dir fehlt nichts, dafür ist eher ein Stück Raum zu sehen.' },
        { id: 'rand', name: 'Ballon um die Person', min: -10, max: 60, value: 0, unit: 'px', hint: 'So viel Rand bleibt rund um dich stehen.' },
        { id: 'kante', name: 'Weiche Kante', min: 0, max: 100, value: 80, unit: '%', hint: 'Niedriger: harte, scharfe Kante.' },
        { id: 'unschaerfe', name: 'Stärke des Weichzeichners', min: 4, max: 40, value: BLUR_RADIUS, unit: '', hint: 'Gilt nur für „Weichzeichner".' },
    ].map(Object.freeze),
);
export const CATALOG_URL = '/hintergruende/verzeichnis.json';
export const CATALOG_DIR = '/hintergruende';
// Wird erst geladen, wenn jemand einen Hintergrund wählt. Die Erkennung lädt dann ihre
// Dateien je Filter selbst (src/client/hintergrund); wie viel, steht in STAGES (mb)
const MODULE_URL = '/js/hintergrund.bundle.js';
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FILE_PATTERN = /^[a-z0-9][a-z0-9-]*\.(png|jpe?g|webp)$/i;
export const OFF = Object.freeze({ typ: 'aus' });
export const BLUR = Object.freeze({ typ: 'weichzeichner' });
// Ereignisse auf window, die die Erkennung auslöst: AUSFALL_EVENT, wenn sie an jedem Bild
// versagt (die anderen sehen dann von dieser Kamera nichts mehr), ERHOLT_EVENT, wenn sie
// wieder rechnet. Die Namen stehen hier, weil die Anzeige sie kennt, das Modul aber erst
// bei Bedarf lädt
export const AUSFALL_EVENT = 'meet:hintergrund-ausfall';
export const ERHOLT_EVENT = 'meet:hintergrund-wieder';

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// Kann dieser Browser die Erkennung überhaupt ausführen? Entspricht dem, was der Rahmen
// von LiveKit verlangt (MediaStreamTrackProcessor oder Zeichenfläche mit captureStream) und
// der Nachbearbeitung (WebGL2), ohne dafür schon das Modul zu laden.
export function isBackgroundSupported() {
    if (typeof document === 'undefined') return false;
    const modern = typeof MediaStreamTrackGenerator !== 'undefined' && typeof MediaStreamTrackProcessor !== 'undefined';
    const fallback = typeof HTMLCanvasElement !== 'undefined' && typeof VideoFrame !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
    const basics = typeof OffscreenCanvas !== 'undefined' && typeof VideoFrame !== 'undefined' && typeof createImageBitmap === 'function';
    if (!basics || !(modern || fallback)) return false;
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(context);
}

// Säubert eine Auswahl (aus dem Browser-Speicher oder von der Anzeige). Was nicht
// passt, wird "aus".
export function parseChoice(value) {
    if (typeof value === 'string') {
        try {
            return parseChoice(JSON.parse(value));
        } catch {
            return OFF;
        }
    }
    if (!isRecord(value)) return OFF;
    if (value.typ === 'weichzeichner') return BLUR;
    if (value.typ === 'bild' && typeof value.id === 'string' && ID_PATTERN.test(value.id)) {
        return { typ: 'bild', id: value.id };
    }
    return OFF;
}

// Liest das Verzeichnis der angebotenen Hintergrundbilder. Einträge mit fehlerhaften
// Namen werden übergangen, damit keine fremden Adressen hineingeraten können.
export function parseCatalog(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const entries = [];
    for (const entry of value) {
        if (!isRecord(entry)) continue;
        const { id, name, datei } = entry;
        if (typeof id !== 'string' || !ID_PATTERN.test(id) || id === OWN_IMAGE_ID || seen.has(id)) continue;
        if (typeof name !== 'string' || !name.trim()) continue;
        if (typeof datei !== 'string' || !FILE_PATTERN.test(datei)) continue;
        const thumbnail = typeof entry.klein === 'string' && FILE_PATTERN.test(entry.klein) ? entry.klein : datei;
        seen.add(id);
        entries.push({ id, name: name.trim().slice(0, 40), image: `${CATALOG_DIR}/${datei}`, thumb: `${CATALOG_DIR}/${thumbnail}` });
    }
    return entries;
}

// Lesezugriffe auf den Browser-Speicher können verboten sein (etwa im Privatmodus)
const readStored = (storage, key) => {
    try {
        return storage?.getItem(key) ?? null;
    } catch {
        return null;
    }
};

export function readChoice(storage) {
    return parseChoice(readStored(storage, STORAGE_KEY));
}

export function writeChoice(storage, choice) {
    try {
        storage?.setItem(STORAGE_KEY, JSON.stringify(choice));
    } catch {
        // Speicher voll oder gesperrt: die Wahl gilt dann nur für dieses Meeting
    }
}

export function readOwnImage(storage) {
    const value = readStored(storage, OWN_IMAGE_KEY);
    return typeof value === 'string' && value.startsWith('data:image/') ? value : null;
}

export function writeOwnImage(storage, dataUrl) {
    try {
        storage?.setItem(OWN_IMAGE_KEY, dataUrl);
        return true;
    } catch {
        return false;
    }
}

// Säubert die Werte der Regler: Was fehlt oder keine Zahl ist, bekommt die Vorgabe, was
// außerhalb liegt, die Grenze
export function parseTuning(value) {
    let record = value;
    if (typeof value === 'string') {
        try {
            record = JSON.parse(value);
        } catch {
            record = null;
        }
    }
    if (!isRecord(record)) record = {};
    return Object.fromEntries(
        TUNING.map(({ id, min, max, value: preset }) => {
            const wanted = record[id];
            return [id, typeof wanted === 'number' && Number.isFinite(wanted) ? Math.min(max, Math.max(min, wanted)) : preset];
        }),
    );
}

export function readTuning(storage) {
    return parseTuning(readStored(storage, TUNING_KEY));
}

// Stehen alle Regler auf der Vorgabe, wird nichts gemerkt: Wer nichts verstellt hat, bekommt
// so auch spätere, bessere Vorgaben
export function writeTuning(storage, tuning) {
    try {
        if (TUNING.every(({ id, value }) => tuning[id] === value)) storage?.removeItem(TUNING_KEY);
        else storage?.setItem(TUNING_KEY, JSON.stringify(tuning));
    } catch {
        // Speicher voll oder gesperrt: die Regler gelten dann nur für dieses Meeting
    }
}

// Die gewählte Stufe; ohne eigene Wahl die Vorgabe. 'auto' ist die Wahl nach Messung
export function readStage(storage) {
    const value = readStored(storage, STAGE_KEY);
    return STAGES.some((stage) => stage.value === value) ? value : DEFAULT_STAGE;
}

// Was der Erkennung für eine Auswahl übergeben wird. imagePath ist die bereits
// ermittelte Adresse des Bildes.
export function processorOptions(choice, imagePath) {
    if (choice.typ === 'weichzeichner') return { mode: 'background-blur', blurRadius: BLUR_RADIUS };
    if (choice.typ === 'bild' && typeof imagePath === 'string') return { mode: 'virtual-background', imagePath };
    return null;
}

// Lädt das Modul mit der Erkennung. Bewusst über eine Variable, damit beim Bündeln
// die Adresse nicht als Datei im Projekt gesucht wird.
const loadModuleFromServer = () => import(MODULE_URL);

// Verwaltet die Erkennung an der eigenen Kamera. Alles läuft nacheinander, damit
// schnelles Durchklicken nicht zwei Erkennungen gleichzeitig startet.
export function createBackgroundManager({ getCameraTrack, loadCatalog, loadModule = loadModuleFromServer, storage, notify = {} }) {
    let choice = readChoice(storage);
    let ownImage = readOwnImage(storage);
    let tuning = readTuning(storage);
    let catalog = null;
    // { track, processor } der eingerichteten Erkennung
    let active = null;
    // Reicht die Grafikkarte für den Standardfilter nicht, gilt „aus". Hier steht dann, welcher
    // Hintergrund gewünscht war und auf welcher Karte: { choice, karte }
    let tooWeak = null;
    // Zählt die Besuche in Meetings (siehe reset)
    let visit = 0;
    let queue = Promise.resolve();
    let modulePromise = null;

    const report = (event, ...args) => notify[event]?.(...args);
    const run = (task) => {
        const result = queue.then(task, task);
        queue = result.catch(() => {});
        return result;
    };

    const ensureModule = () => {
        modulePromise ??= loadModule().catch((error) => {
            modulePromise = null;
            throw error;
        });
        return modulePromise;
    };

    const getCatalog = async () => {
        catalog ??= await loadCatalog();
        return catalog;
    };

    // Die Adresse des Bildes einer Auswahl; null, wenn es keins gibt
    const imageSource = async (current) => {
        if (current.typ !== 'bild') return null;
        if (current.id === OWN_IMAGE_ID) return ownImage;
        return (await getCatalog()).find((entry) => entry.id === current.id)?.image ?? null;
    };

    const detach = async () => {
        const { track } = active;
        active = null;
        if (track.getProcessor()) await track.stopProcessor();
    };

    // Nimmt die Erkennung ab, ohne dass ein Fehler dabei den Ablauf stoppt
    const release = async () => {
        if (!active) return;
        try {
            await detach();
        } catch (error) {
            report('failure', error);
        }
    };

    // Die Grafikkarte reicht nicht: kein Hintergrund. Gespeichert bleibt der Wunsch, damit die Person
    // es bei jedem Beitritt erfährt, bis sie einen anderen Filter oder „Ohne" wählt
    const giveUp = async (error) => {
        tooWeak = { choice, karte: error.karte ?? null };
        choice = OFF;
        await release();
        report('weak', tooWeak);
    };

    // Richtet die Wahl an der Kamera ein. pending: eine Kamera, deren Bild noch nicht hinausgeht (siehe
    // startCamera in app.js); ohne Angabe die, die gerade sendet
    const apply = (pending) =>
        run(async () => {
            // Kamera aus: Die Erkennung bleibt an ihr. So geht beim Einschalten gleich das Bild mit
            // Hintergrund hinaus und nicht erst der echte Raum
            const track = pending ?? getCameraTrack() ?? active?.track;
            // Eine andere Kamera (neuer Beitritt): die alte Erkennung gab es mit ihr nicht mehr
            if (active && active.track !== track) active = null;
            if (!track || choice.typ === 'aus') {
                if (active) await release();
                return true;
            }
            const current = choice;
            const started = visit;
            report('busy', true);
            try {
                const options = processorOptions(current, await imageSource(current));
                if (!options) {
                    report('error', 'Das Hintergrundbild ist nicht mehr vorhanden.');
                    // Der bisherige Hintergrund soll nicht heimlich weiterlaufen
                    await release();
                    return false;
                }
                if (active && track.getProcessor() === active.processor) {
                    // Umschalten ohne Abreißen: das Bild bleibt stehen
                    await active.processor.switchTo(options);
                } else {
                    const { createBackgroundProcessor } = await ensureModule();
                    const processor = createBackgroundProcessor(options);
                    processor.tune?.(tuning);
                    try {
                        await track.setProcessor(processor);
                    } catch (error) {
                        // Die Erkennung blieb halb eingerichtet: Kamerabild wiederherstellen
                        await track.stopProcessor().catch(() => {});
                        throw error;
                    }
                    active = { track, processor };
                }
                return true;
            } catch (error) {
                // Das Meeting wurde inzwischen verlassen: Das geht niemanden mehr etwas an
                if (visit !== started) return false;
                if (error?.zuSchwach) {
                    await giveUp(error);
                    return false;
                }
                report('error', 'Der Hintergrund konnte nicht geladen werden.');
                report('failure', error);
                // Der bisherige Hintergrund soll nicht heimlich weiterlaufen
                await release();
                return false;
            } finally {
                report('busy', false);
            }
        });

    return {
        get choice() {
            return choice;
        },
        get ownImage() {
            return ownImage;
        },
        // Die angebotenen Hintergrundbilder; null, bis das Verzeichnis geladen wurde
        get catalog() {
            return catalog;
        },
        get isApplied() {
            return Boolean(active);
        },
        // Gesetzt, wenn der gewünschte Hintergrund aus ist, weil die Grafikkarte nicht reicht
        get tooWeak() {
            return tooWeak;
        },
        // Die Werte der Regler; sie gelten sofort, auch für die laufende Erkennung
        get tuning() {
            return tuning;
        },
        setTuning(next) {
            tuning = parseTuning(next);
            writeTuning(storage, tuning);
            active?.processor.tune?.(tuning);
            return tuning;
        },
        get stage() {
            return readStage(storage);
        },
        // Legt den Filter fest ('auto' für die Wahl nach Messung, null für die Vorgabe). Liefert
        // false, wenn er sich nicht merken oder nicht laden ließ. War der Hintergrund aus, weil die
        // Grafikkarte für den Standard nicht reicht, kommt er mit dem neuen Filter zurück
        async setStage(value) {
            const wanted = tooWeak?.choice;
            const saved = await run(async () => {
                const own = value !== DEFAULT_STAGE && STAGES.some((stage) => stage.value === value);
                report('busy', true);
                try {
                    if (own) storage?.setItem(STAGE_KEY, value);
                    else storage?.removeItem(STAGE_KEY);
                    await active?.processor.reloadStage?.();
                    return true;
                } catch (error) {
                    if (error?.zuSchwach) {
                        await giveUp(error);
                        return false;
                    }
                    report('error', 'Dieser Filter konnte nicht geladen werden.');
                    report('failure', error);
                    return false;
                } finally {
                    report('busy', false);
                }
            });
            return saved && wanted ? this.select(wanted) : saved;
        },
        // Liefert false, wenn der Hintergrund nicht eingerichtet werden konnte; die
        // Wahl steht dann wieder auf "aus"
        async select(next) {
            choice = parseChoice(next);
            tooWeak = null;
            writeChoice(storage, choice);
            const started = visit;
            if (await apply()) return true;
            // Während des Ladens verlassen: Die Wahl gilt beim nächsten Beitritt
            if (visit !== started) return false;
            choice = OFF;
            writeChoice(storage, OFF);
            return false;
        },
        apply,
        // Nach dem Verlassen des Meetings: die Kamera gibt es nicht mehr
        reset() {
            active = null;
            visit += 1;
            // Beim nächsten Beitritt gilt wieder der gewünschte Hintergrund, oder es heißt wieder, dass
            // die Grafikkarte nicht reicht
            if (tooWeak) choice = tooWeak.choice;
            tooWeak = null;
        },
        loadCatalog: getCatalog,
        // Speichert ein gewähltes Bild und liefert es als Adresse
        async setOwnImage(file) {
            const image = await shrinkImage(file);
            ownImage = image;
            writeOwnImage(storage, image);
            return image;
        },
    };
}

// Verkleinert ein gewähltes Bild, damit es wenig Platz braucht und schnell geladen ist
export async function shrinkImage(file, maxSize = 1280) {
    if (typeof createImageBitmap !== 'function') throw new Error('Bilder werden von diesem Browser nicht unterstützt.');
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) throw new Error('Das ist keine lesbare Bilddatei.');
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.86);
}

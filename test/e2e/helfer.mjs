// Gemeinsame Hilfe für die Bildschirm-Tests: Personen betreten den Raum über die echte
// Seite, Zustände werden am Bildschirm gelesen, Prüfungen zählen ihr Ergebnis.

import { Browser, sleep } from './browser.mjs';

// Meldungen der LiveKit-Bibliothek, die keinen Fehler der Anwendung bedeuten. Am
// 13.12.2026 gemessen:
// - Nach dem Verlassen mit geteiltem Bild meldet sie eine nicht verarbeitete Ablehnung.
//   Alle Spuren sind beendet, der erneute Beitritt funktioniert.
// - Bei verweigertem Mikrofon nimmt sie ihre beim Server vorzeitig reservierte Spur
//   zurück; die Antwort des Servers kommt danach an und heißt dann „missing track
//   resolver". Nach dem erneuten Versuch kommen Bild und Ton der Person bei allen an.
// - Wird eine Verbindung von einer Seite durchtrennt (Server getrennt, Server neu
//   gestartet), meldet sie Fehler auf ihren Datenkanälen. Der Raum wird danach neu
//   aufgebaut, Ton und Bild laufen wieder.
// - Verlässt jemand den Raum, während bei den anderen noch eine seiner Spuren ankommt,
//   verwirft sie diese: „Tried to add a track for a participant, that's not present".
//   Die Spur gehört dem, der weg ist, es fehlt nichts. Am 13.12.2026 im ganzen Test zweimal
//   gesehen, als eine Seite wenige Hundertstelsekunden nach dem erneuten Beitritt neu
//   geladen wurde; die Meldung lief vor dem Beitritt der neuen Sitzung. Gezielt
//   nachgestellt (50 Durchgänge) trat sie nicht auf.
//
// Eine Meldung der Hintergrund-Erkennung, die ebenfalls keinen Fehler bedeutet (14.12.2026):
// - MediaPipe meldet den Start seines Rechenwerks auf dem Prozessor über console.error, ein
//   Hinweis ohne Störung. Seit die Erkennung das Rechenwerk des Prozessors nutzt.
// Dasselbe von ONNX Runtime (nur auf der starken Stufe, beim Anlegen der Rechensitzung): zwei
// Warnungen mit der Kennung „W:onnxruntime", dass Formrechnungen auf dem Prozessor laufen. Für
// das Modell MODNet ist das die Regel; die eingestellte Stufe der Bibliothek ändert daran nichts
export const HARMLESS = [
    /Cancelled publication by calling unpublish/,
    /^missing track resolver for [\w-]+( Object)?$/,
    /^DataChannel error on (lossy|reliable): /,
    /^publisher data channel '[^']+' closed unexpectedly/,
    /^Tried to add a track for a participant, that's not present\. Sid: PA_\w+( Object)?$/,
    /^INFO: Created TensorFlow Lite XNNPACK delegate/,
    /\[W:onnxruntime:/,
];

export function createChecks() {
    const results = [];
    return {
        results,
        group(title) {
            console.log(`\n${title}`);
        },
        check(name, ok, detail = '') {
            results.push({ name, ok: Boolean(ok), detail });
            console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  — ${detail}`}`);
        },
        // Eine Prüfung, die erst nach einer Bedingung etwas ergibt: wirft bei Zeitüberschreitung
        async soon(name, expression, { page, timeout = 15_000 } = {}) {
            try {
                const value = await page.waitFor(expression, { timeout, label: name });
                results.push({ name, ok: true, detail: '' });
                console.log(`  ok   ${name}`);
                return value;
            } catch (error) {
                results.push({ name, ok: false, detail: error.message });
                console.log(`  FAIL ${name}  — ${error.message}`);
                return null;
            }
        },
    };
}

// Verwaltet die Browser der Teilnehmer. Jeder bekommt eine eigene Instanz auf einem
// eigenen Port; am Ende werden alle sauber beendet.
export class Troupe {
    // pageOptions: an jeden Tab weitergereichte Einstellungen (locale, timezoneId, init)
    constructor(env, pageOptions = {}) {
        this.env = env;
        this.pageOptions = pageOptions;
        // Jeder Eintrag: { browser, page }
        this.members = [];
        // Fehlermeldungen aus Tabs, die schon geschlossen sind: { name, group, errors }
        this.errorLog = [];
        // Die Gruppe, die gerade läuft (run.mjs setzt sie): Sie sagt später, woher eine
        // Meldung kam
        this.group = '';
        this.nextPort = 9352;
    }

    // Alle Fehlermeldungen der noch offenen und der schon geschlossenen Tabs
    allErrors() {
        return [
            ...this.errorLog,
            ...this.members
                .map((member) => ({ name: member.page.name, group: this.group, errors: member.page.unexpectedErrors({ ignore: HARMLESS }) }))
                .filter((entry) => entry.errors.length),
        ];
    }

    // Öffnet die Einstiegsseite für ein Meeting, ohne beizutreten. hue: Farbton des
    // Hintergrunds im Kunstbild, pattern: dessen feines Muster, init: Programm, das vor dem
    // Seitenprogramm läuft (siehe browser.mjs)
    async open(name, { url, phone = false, width, height, hue, pattern, init } = {}) {
        const browser = await Browser.start(this.nextPort++, name);
        // pattern gehört zum Kunstbild, nicht zum Tab: es geht nicht an browser.open
        const { pattern: defaultPattern, ...tabOptions } = this.pageOptions;
        const page = await browser.open(url ?? `${this.env.baseUrl}/`, { phone, width, height, ...tabOptions, ...(init ? { init } : {}) });
        page.autoAcceptDialogs = true;
        const member = { browser, page };
        this.members.push(member);
        await page.waitFor('document.readyState === "complete" && !!document.getElementById("name-input")', { label: `${name}: Einstiegsseite` });
        const showsPattern = pattern ?? defaultPattern;
        await page.evaluate(`(() => { window.__meetE2E.name = ${JSON.stringify(name)}; if (${Number.isInteger(hue)}) window.__meetE2E.farbton = ${hue}; if (${showsPattern !== undefined}) window.__meetE2E.muster = ${Boolean(showsPattern)}; })()`);
        return member;
    }

    // Öffnet die Verwaltungsseite
    async openAdmin(name = 'Verwaltung') {
        const browser = await Browser.start(this.nextPort++, name);
        const page = await browser.open(`${this.env.baseUrl}/admin`, this.pageOptions);
        page.autoAcceptDialogs = true;
        const member = { browser, page };
        this.members.push(member);
        await page.waitFor('document.readyState === "complete" && !!document.getElementById("login-form")', { label: `${name}: Verwaltungsseite` });
        return member;
    }

    // Betritt das Meeting über die Seite: Namen eingeben, auf „Teilnehmen" klicken
    async enter(name, code, options = {}) {
        const member = await this.open(name, { ...options, url: `${this.env.baseUrl}/${code}` });
        await member.page.type('#name-input', name);
        await member.page.click('#join-button');
        await inRoom(member.page);
        return member;
    }

    // Schließt Browser und Tab einer Person. Fehlermeldungen des Tabs werden vorher
    // gesammelt: am Ende darf keine unerklärliche dabeisein.
    async close(member) {
        const index = this.members.indexOf(member);
        if (index === -1) return;
        this.members.splice(index, 1);
        const errors = member.page.unexpectedErrors({ ignore: HARMLESS });
        if (errors.length) this.errorLog.push({ name: member.page.name, group: this.group, errors });
        await member.page.close().catch(() => {});
        await member.browser.close();
    }

    get pages() {
        return this.members.map((member) => member.page);
    }

    // Schließt alle. (Eine Kopie der Liste: close() nimmt jeden aus der Liste heraus,
    // splice() hier würde sie vorher leeren und nichts würde geschlossen)
    async closeAll() {
        for (const member of this.members.slice()) await this.close(member);
    }

    // Verlässt den Raum über die Schaltfläche und die Rückfrage und wartet auf die
    // Einstiegsseite
    async leave(page) {
        await page.click('#leave');
        await page.click('#leave-confirm');
        await page.waitFor('!document.getElementById("join-view").hidden', { label: `${page.name}: zurück auf der Einstiegsseite` });
    }
}

// Der Raum ist offen: Teilnehmeransicht sichtbar, kein Hinweis-Fenster, eine Kachel da
export const inRoom = (page) =>
    page.waitFor(
        `!document.getElementById('room-view').hidden && document.getElementById('overlay').hidden && document.querySelectorAll('#tiles .tile').length >= 1`,
        { label: `${page.name}: im Raum`, timeout: 40_000 },
    );

const findTile = `[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name')?.textContent === NAME)`;

// Zustand der Kachel einer Person, wie sie auf dieser Seite zu sehen ist. Misst über
// 1,2 s, ob laufend neue Bilder ankommen.
export async function tileState(page, name) {
    return page.evaluate(`(async () => {
        const NAME = ${JSON.stringify(name)};
        const tile = ${findTile};
        if (!tile) return null;
        const video = tile.querySelector('video');
        const quality = () => (video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality().totalVideoFrames : 0);
        const before = quality();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const audio = tile.querySelector('.tile-audio');
        return {
            label: tile.querySelector('.tile-name').textContent,
            noVideo: tile.classList.contains('no-video'),
            muted: tile.classList.contains('muted'),
            avatar: tile.querySelector('.tile-avatar').textContent,
            playing: Boolean(video.srcObject),
            videoWidth: video.videoWidth,
            frames: quality() - before,
            audioLive: Boolean(audio?.srcObject?.getAudioTracks().some((track) => track.readyState === 'live')),
        };
    })()`);
}

// Kachel mit geteiltem Bildschirm: wer teilt, und ob Bilder laufen
export function screenState(page) {
    return page.evaluate(`(async () => {
        const tile = document.querySelector('#tiles .tile-screen');
        if (!tile) return null;
        const video = tile.querySelector('video');
        const quality = () => (video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality().totalVideoFrames : 0);
        const before = quality();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return { label: tile.querySelector('.tile-name').textContent, videoWidth: video.videoWidth, videoHeight: video.videoHeight, frames: quality() - before };
    })()`);
}

// Messungen an dem Kamerabild einer Person, wie es diese Seite empfängt (drei Bilder
// im Abstand von 120 ms, klein gerechnet auf 320 × 180, daraus der Mittelwert):
//   backgroundSharpness  mittlerer Helligkeitssprung benachbarter Pixel in den oberen
//                        Ecken. Dort liegt im Kunstbild das feine Muster, ein
//                        Weichzeichner macht daraus eine glatte Fläche
//   background           mittlere Farbe dort [rot, grün, blau]
//   face                 mittlere Farbe im Gesicht der gezeichneten Person [rot, grün,
//                        blau]. Es hat Hautton; ein Hintergrundbild, das die Person
//                        durchschimmern lässt, verändert diese Farbe
export function picture(page, name) {
    return page.evaluate(`(async () => {
        const NAME = ${JSON.stringify(name)};
        const video = ${findTile}?.querySelector('video');
        if (!video?.srcObject || !video.videoWidth) return null;
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const context = canvas.getContext('2d');
        const samples = [];
        for (let round = 0; round < 3; round += 1) {
            if (round) await new Promise((resolve) => setTimeout(resolve, 120));
            context.drawImage(video, 0, 0, 320, 180);
            const { data } = context.getImageData(0, 0, 320, 180);
            const corners = [[4, 4, 88, 50], [228, 4, 88, 50]];
            let jump = 0;
            let counted = 0;
            const sum = [0, 0, 0];
            let pixels = 0;
            for (const [left, top, width, height] of corners) {
                for (let y = top; y < top + height; y += 1) {
                    for (let x = left; x < left + width; x += 1) {
                        const i = (y * 320 + x) * 4;
                        if (x > left) {
                            jump += Math.abs(data[i] - data[i - 4]);
                            counted += 1;
                        }
                        sum[0] += data[i];
                        sum[1] += data[i + 1];
                        sum[2] += data[i + 2];
                        pixels += 1;
                    }
                }
            }
            // Das Gesicht der gezeichneten Person: zwischen den Augen, über dem Mund. Und der
            // Pullover darunter: die starke Erkennung (MODNet) nimmt ihn als Person, die schwache
            // (MediaPipe) sieht in der Zeichnung nur Gesicht und Haare
            const box = (left, top) => {
                const farbe = [0, 0, 0];
                let zaehler = 0;
                for (let y = top; y < top + 20; y += 1) {
                    for (let x = left; x < left + 20; x += 1) {
                        const i = (y * 320 + x) * 4;
                        farbe[0] += data[i];
                        farbe[1] += data[i + 1];
                        farbe[2] += data[i + 2];
                        zaehler += 1;
                    }
                }
                return farbe.map((value) => value / zaehler);
            };
            samples.push({
                backgroundSharpness: jump / counted,
                background: sum.map((value) => value / pixels),
                face: box(150, 62),
                body: box(150, 150),
            });
        }
        const average = (pick) => samples.reduce((total, sample) => total + pick(sample), 0) / samples.length;
        return {
            backgroundSharpness: Math.round(average((sample) => sample.backgroundSharpness) * 100) / 100,
            background: [0, 1, 2].map((channel) => Math.round(average((sample) => sample.background[channel]))),
            face: [0, 1, 2].map((channel) => Math.round(average((sample) => sample.face[channel]))),
            body: [0, 1, 2].map((channel) => Math.round(average((sample) => sample.body[channel]))),
            width: video.videoWidth,
            height: video.videoHeight,
        };
    })()`);
}

// Zeigt das Gesicht noch Hautton? Die gezeichnete Person trägt #d7a184 (rot deutlich vor
// blau). Vor dem eigenen Kamerabild und vor dem Weichzeichner bleibt die Figur so
export const showsFace = ([red, , blue]) => red - blue > 40 && red > 140;

// Ist der Pullover noch da? Er trägt #2f4f8f (blau deutlich vor rot). Vor einem Hintergrundbild
// bleibt diese Farbe nur, wo die Erkennung den Körper als Person stehen lässt
export const showsBody = ([red, , blue]) => blue - red > 40;

// Hebt sich das Gesicht noch vom Hintergrund ab? Vor einem Hintergrundbild lässt die
// Erkennung eine gezeichnete Figur halb durchscheinen; ersetzt sie die Person ganz, bliebe
// nur die Hintergrundfarbe. (Ein echter Mensch bleibt nach derselben Erkennung deckend,
// was mit einer Zeichnung nicht zu prüfen ist)
export const standsOut = (face, background) => face.some((channel, index) => Math.abs(channel - background[index]) > 30);

// Zustand einer Schaltfläche in der Leiste unten: gedrückt, rot (aus), hervorgehoben
// (geteilter Bildschirm), Aufschrift
export const controlState = (page, id) =>
    page.evaluate(`(() => { const button = document.getElementById('${id}'); return { pressed: button.getAttribute('aria-pressed'), off: button.classList.contains('off'), active: button.classList.contains('active'), label: button.querySelector('.control-label').textContent }; })()`);

// Zustand der Verbindungsanzeige in der Kopfzeile
export function connectionState(page) {
    return page.evaluate(`(() => {
        const element = document.getElementById('room-connection');
        if (!element) return null;
        return { ...element.dataset, text: element.textContent.trim(), title: element.title };
    })()`);
}

// Der Titel des Hinweis-Fensters (leer, wenn keines offen ist)
export const overlayTitle = (page) =>
    page.evaluate(`(() => { const el = document.getElementById('overlay'); return el.hidden ? '' : document.getElementById('overlay-title').textContent; })()`);

export const bannerText = (page) =>
    page.evaluate(`(() => { const el = document.getElementById('banner'); return el.hidden ? '' : el.querySelector('span')?.textContent ?? ''; })()`);

// Klickt im offenen Hinweis-Fenster auf die Schaltfläche mit dieser Aufschrift
export function clickOverlayAction(page, label) {
    return page.evaluate(`(() => {
        const button = [...document.querySelectorAll('#overlay-actions button')].find((el) => el.textContent === ${JSON.stringify(label)});
        if (!button) return false;
        button.click();
        return true;
    })()`);
}

// Alle Kunstspuren dieser Seite sind beendet (Kamera, Mikrofon, Bildschirm freigegeben)
export const allTracksEnded = (page) =>
    page.evaluate(`(() => { const tracks = window.__meetE2E.spuren; return { count: tracks.length, live: tracks.filter((track) => track.readyState !== 'ended').length }; })()`);

export { sleep };

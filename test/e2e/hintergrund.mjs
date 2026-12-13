// Geräte und Hintergrund: das Fenster für Geräte, verweigerte Freigabe, Weichzeichner,
// Hintergrundbild, eigenes Bild, und ob die Wahl einen erneuten Beitritt überlebt.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { controlState, inRoom, picture, showsFace, sleep, standsOut, tileState } from './helfer.mjs';

export const title = 'Geräte und Hintergrund';

// Eine kleine gültige PNG-Datei in einer Farbe
function png(width, height, [red, green, blue]) {
    const chunk = (type, data) => {
        const name = Buffer.from(type, 'ascii');
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
        return Buffer.concat([length, name, data, crc]);
    };
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const at = y * (width * 3 + 1) + 1 + x * 3;
            raw[at] = red;
            raw[at + 1] = green;
            raw[at + 2] = blue;
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const dialogOpen = (page, id) => page.evaluate(`document.getElementById('${id}').open`);
const backgroundPressed = (page) => page.evaluate(`document.getElementById('toggle-hintergrund').getAttribute('aria-pressed')`);
const chosen = (page, name) => page.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].find((el) => el.querySelector('.hintergrund-name').textContent === ${JSON.stringify(name)}).getAttribute('aria-checked')`);
const choose = async (page, name) => {
    await page.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].find((el) => el.querySelector('.hintergrund-name').textContent === ${JSON.stringify(name)}).click()`);
};
// Wartet, bis die Erkennung mit dieser Wahl eingerichtet ist und kein Hinweis mehr läuft
const settled = (page, name) =>
    page.waitFor(`document.getElementById('hintergrund-status').hidden${name ? ` && [...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].some((el) => el.querySelector('.hintergrund-name').textContent === ${JSON.stringify(name)} && el.getAttribute('aria-checked') === 'true')` : ''}`, {
        label: name ? `Hintergrund ${name} eingerichtet` : 'Hintergrund eingerichtet',
        timeout: 90_000,
    });
// Das vom Server geführte Mikrofon einer Person: { count, stumm } – oder null, wenn die
// Person nicht im Raum ist. (Das Server-SDK liefert Aufzählungen als Zahlen; toJson
// macht die beschriftete Form daraus)
const serverMicrophone = async (env, code, name) => {
    const person = (await env.participants(code)).find((candidate) => candidate.name === name);
    if (!person) return null;
    const microphones = [...person.tracks]
        .map((track) => (typeof track.toJson === 'function' ? track.toJson() : track))
        .filter((track) => track.source === 'MICROPHONE');
    return { count: microphones.length, stumm: microphones.some((track) => track.muted) };
};

export async function run({ env, t, check }) {
    const meeting = await env.createMeeting({ minutes: 30 });
    // Anna tritt mit rotem, fein gemustertem Hintergrund ins Kunstbild ein (siehe
    // browser.mjs): daran lässt sich der Weichzeichner und ein anderes Hintergrundbild
    // an dem Bild messen, das Ben empfängt
    const anna = await t.enter('Anna', meeting.code, { hue: 0 });
    const ben = (await t.enter('Ben', meeting.code, { hue: 120 })).page;
    const a = anna.page;
    // Messung an Bens Seite: das Bild, das er von Anna empfängt (nach 2 s Laufzeit)
    const seenByBen = async () => {
        await sleep(2000);
        return picture(ben, 'Anna');
    };

    // ─── Geräte ───
    await a.click('#toggle-settings');
    await a.waitFor(`document.getElementById('settings-dialog').open`, { label: 'Gerätefenster offen' });
    const lists = await a.evaluate(`['mic-select', 'camera-select', 'speaker-select'].map((id) => document.getElementById(id).options.length)`);
    check('das Gerätefenster listet Mikrofon, Kamera und Lautsprecher', lists.every((length) => length >= 1), lists.join());
    await a.click('#settings-close');
    check('das Gerätefenster schließt über das Kreuz', !(await dialogOpen(a, 'settings-dialog')));
    await a.click('#toggle-settings');
    await a.waitFor(`document.getElementById('settings-dialog').open`);
    await a.press('Escape');
    await sleep(400);
    check('das Gerätefenster schließt mit Escape', !(await dialogOpen(a, 'settings-dialog')));

    // ─── Verweigerte Freigabe ───
    // Cara: der Browser verweigert Mikrofon und Kamera. Der Raum muss trotzdem aufgehen
    const cara = await t.open('Cara', { url: `${env.baseUrl}/${meeting.code}` });
    await cara.page.evaluate(`window.__meetE2E.verweigern = true`);
    await cara.page.type('#name-input', 'Cara');
    await cara.page.click('#join-button');
    await inRoom(cara.page);
    await cara.page.waitFor(`!document.getElementById('banner').hidden`, { label: 'Hinweis zur Freigabe' });
    const banner = await cara.page.evaluate(`document.getElementById('banner').textContent`);
    check('verweigerte Freigabe: der Raum öffnet trotzdem, mit Hinweis', /konnten nicht aktiviert werden: Mikrofon, Kamera/.test(banner), banner);
    await a.waitFor(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].some((el) => el.querySelector('.tile-name').textContent === 'Cara')`, { label: 'Anna sieht Caras Kachel' });
    check('verweigerte Freigabe: die anderen sehen Cara ohne Bild, stumm', (await tileState(a, 'Cara'))?.noVideo === true && (await tileState(a, 'Cara'))?.muted === true);
    check('verweigerte Freigabe: Mikrofon und Kamera gelten als ausgeschaltet', (await controlState(cara.page, 'toggle-mic')).off === true && (await controlState(cara.page, 'toggle-camera')).off === true);
    await cara.page.evaluate(`window.__meetE2E.verweigern = false`);
    await cara.page.evaluate(`[...document.querySelectorAll('#banner button')].find((el) => el.textContent === 'Erneut versuchen').click()`);
    await cara.page.waitFor(`document.getElementById('banner').hidden`, { label: 'Hinweis weg nach erneutem Versuch' });
    check('„Erneut versuchen" holt die Geräte ein, der Hinweis verschwindet', (await cara.page.evaluate(`document.querySelector('#tiles .tile.local video')?.videoWidth`)) > 0);
    await ben.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'Cara'); return !tile.classList.contains('no-video') && !tile.classList.contains('muted') && tile.querySelector('video').videoWidth > 0; })()`, { label: 'Ben sieht Cara mit Bild' });
    const caraBeiBen = await tileState(ben, 'Cara');
    check('nach dem erneuten Versuch sehen die anderen Bild und Ton von Cara', caraBeiBen?.playing && caraBeiBen.frames > 0 && caraBeiBen.audioLive === true && !caraBeiBen.muted && !caraBeiBen.noVideo, JSON.stringify(caraBeiBen));
    check('nach dem erneuten Versuch sind Mikrofon und Kamera eingeschaltet', (await controlState(cara.page, 'toggle-mic')).off === false && (await controlState(cara.page, 'toggle-camera')).off === false);
    await t.close(cara);
    await ben.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`);

    // David: nur das Mikrofon ist verweigert. Der Hinweis nennt allein das Mikrofon, das
    // Bild läuft; nach der Freigabe verschwindet der Hinweis und der Ton kommt
    const david = await t.open('David', { url: `${env.baseUrl}/${meeting.code}` });
    await david.page.evaluate(`window.__meetE2E.verweigern = 'audio'`);
    await david.page.type('#name-input', 'David');
    await david.page.click('#join-button');
    await inRoom(david.page);
    await david.page.waitFor(`!document.getElementById('banner').hidden`, { label: 'Hinweis zum Mikrofon' });
    const micBanner = await david.page.evaluate(`document.getElementById('banner').textContent`);
    check('nur das Mikrofon verweigert: der Hinweis nennt allein das Mikrofon', /nicht aktiviert werden: Mikrofon\. /.test(micBanner) && !/Kamera/.test(micBanner), micBanner);
    await a.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'David'); return tile && !tile.classList.contains('no-video') && tile.querySelector('video').videoWidth > 0; })()`, { label: 'Anna sieht Davids Bild' });
    const davidBeiAnna = await tileState(a, 'David');
    check('nur das Mikrofon verweigert: das Bild der Person kommt an, stumm', davidBeiAnna?.frames > 0 && davidBeiAnna?.muted === true && davidBeiAnna?.noVideo === false, JSON.stringify(davidBeiAnna));
    await david.page.evaluate(`window.__meetE2E.verweigern = false`);
    await david.page.evaluate(`[...document.querySelectorAll('#banner button')].find((el) => el.textContent === 'Erneut versuchen').click()`);
    await david.page.waitFor(`document.getElementById('banner').hidden`, { label: 'Hinweis weg, Mikrofon frei' });
    check('Mikrofon nachträglich frei: der Hinweis verschwindet', true);
    await a.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'David'); return tile && !tile.classList.contains('muted'); })()`, { label: 'Anna sieht David nicht mehr stumm' });
    const davidTon = await tileState(a, 'David');
    check('Mikrofon nachträglich frei: die anderen sehen die Person nicht mehr stumm, der Ton kommt an', davidTon?.audioLive === true && davidTon?.muted === false, JSON.stringify(davidTon));
    const davidMic = await serverMicrophone(env, meeting.code, 'David');
    check('Mikrofon nachträglich frei: der Server führt genau ein Mikrofon, und zwar als sendend', davidMic?.count === 1 && davidMic.stumm === false, JSON.stringify(davidMic));
    await t.close(david);
    await ben.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`);

    // ─── Hintergrund ───
    // Gemessen wird an Bens Seite, an dem Bild, das er von Anna empfängt. Anna ist mit
    // rotem, fein gemustertem Hintergrund ins Kunstbild getreten (siehe browser.mjs)
    if ((await a.evaluate(`document.getElementById('toggle-hintergrund').hidden`))) {
        check('Hintergrund: dieser Browser kann keine Erkennung, die Schaltfläche bleibt verborgen', true);
        await t.close(anna);
        return;
    }
    await a.click('#toggle-hintergrund');
    await a.waitFor(`document.getElementById('hintergrund-dialog').open && document.querySelectorAll('#hintergrund-grid .hintergrund-wahl').length > 3`, { label: 'Hintergrund-Auswahl' });
    const offers = await a.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-name')].map((el) => el.textContent)`);
    check('die Auswahl bietet Ohne, Weichzeichner, Bilder und Eigenes Bild', offers[0] === 'Ohne' && offers[1] === 'Weichzeichner' && offers.at(-1) === 'Eigenes Bild' && offers.length >= 5, offers.join());
    check('Vorschauen der Bilder sind geladen', await a.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-vorschau img')].every((img) => img.complete && img.naturalWidth > 0)`));

    const klar = await seenByBen();
    check(
        'ohne Hintergrund: das Bild kommt scharf an, die Person hat Hautton',
        klar?.backgroundSharpness > 2 && showsFace(klar.face) && klar.background[0] - klar.background[2] > 20,
        JSON.stringify(klar),
    );

    await choose(a, 'Weichzeichner');
    await settled(a, 'Weichzeichner');
    check('Weichzeichner: eingerichtet, die Schaltfläche zeigt ihn als aktiv', (await backgroundPressed(a)) === 'true');
    check('Weichzeichner: in der Auswahl als gewählt markiert', (await chosen(a, 'Weichzeichner')) === 'true');
    const weich = await seenByBen();
    check(
        'Weichzeichner: die anderen sehen den Hintergrund weichgezogen, die Person bleibt unverändert',
        weich?.backgroundSharpness < klar.backgroundSharpness * 0.5 && showsFace(weich.face),
        `Schärfe des Hintergrunds vorher ${klar.backgroundSharpness}, nachher ${weich?.backgroundSharpness}; Gesicht ${weich?.face}`,
    );
    const weichBild = await tileState(ben, 'Anna');
    check('Weichzeichner: das Bild läuft weiter', weichBild?.videoWidth > 0 && weichBild.frames > 0, JSON.stringify(weichBild));
    check('Weichzeichner: die Wahl ändert nur das eigene Bild, nicht das der anderen', (await picture(a, 'Ben'))?.backgroundSharpness > 2, JSON.stringify(await picture(a, 'Ben')));

    await choose(a, 'Ozean');
    await settled(a, 'Ozean');
    check('Hintergrundbild: eingerichtet, die Schaltfläche zeigt es als aktiv', (await backgroundPressed(a)) === 'true' && (await chosen(a, 'Ozean')) === 'true');
    check('Hintergrundbild: kein Fehlerhinweis', await a.evaluate(`document.getElementById('hintergrund-message').hidden`));
    const ozean = await seenByBen();
    check(
        'Hintergrundbild „Ozean": die anderen sehen es statt des Raums, die Person bleibt zu erkennen',
        ozean?.background[2] - ozean?.background[0] > 60 && standsOut(ozean.face, ozean.background),
        JSON.stringify(ozean),
    );

    // Eigenes Bild: eine einfarbige Datei, an deren Farbe sich erkennen lässt, was ankommt
    const own = [30, 120, 200];
    const file = path.join(os.tmpdir(), `meet-e2e-bild-${process.pid}.png`);
    fs.writeFileSync(file, png(320, 180, own));
    try {
        await choose(a, 'Eigenes Bild');
        await a.setFile('#hintergrund-datei', file);
        await settled(a, 'Eigenes Bild');
        check('eigenes Bild: eingerichtet und als gewählt markiert', (await backgroundPressed(a)) === 'true' && (await chosen(a, 'Eigenes Bild')) === 'true');
        check('eigenes Bild: die Vorschau zeigt das eigene Bild', await a.evaluate(`(() => { const img = [...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].find((el) => el.querySelector('.hintergrund-name').textContent === 'Eigenes Bild').querySelector('img'); return Boolean(img && img.src.startsWith('data:image/') && img.naturalWidth > 0); })()`));
        const eigen = await seenByBen();
        check(
            'eigenes Bild: die anderen sehen genau dieses Bild als Hintergrund, die Person bleibt zu erkennen',
            eigen?.background.every((channel, index) => Math.abs(channel - own[index]) <= 25) && standsOut(eigen.face, eigen.background),
            JSON.stringify(eigen),
        );
    } finally {
        fs.rmSync(file, { force: true });
    }

    await a.click('#hintergrund-close');
    // Die Wahl steht im Browser-Speicher und gilt nach dem Verlassen wieder
    await t.leave(a);
    await ben.waitFor(`document.querySelectorAll('#tiles .tile').length === 1`);
    await a.type('#code-input', meeting.code);
    await a.click('#join-button');
    await inRoom(a);
    await a.waitFor(`document.getElementById('toggle-hintergrund').getAttribute('aria-pressed') === 'true'`, { label: 'Hintergrund nach erneutem Beitritt', timeout: 90_000 });
    check('der gewählte Hintergrund gilt nach dem Verlassen wieder', (await backgroundPressed(a)) === 'true');
    const wiederEigen = await seenByBen();
    check(
        'nach dem erneuten Beitritt kommt wieder das eigene Bild als Hintergrund an',
        wiederEigen?.background.every((channel, index) => Math.abs(channel - own[index]) <= 25) && standsOut(wiederEigen.face, wiederEigen.background),
        JSON.stringify(wiederEigen),
    );

    await a.click('#toggle-hintergrund');
    await a.waitFor(`document.getElementById('hintergrund-dialog').open`);
    await choose(a, 'Ohne');
    await settled(a);
    const wiederKlar = await seenByBen();
    check(
        'Ohne: das Kamerabild ist wieder scharf und unverändert',
        wiederKlar?.backgroundSharpness > 2 && wiederKlar?.background[0] - wiederKlar?.background[2] > 20,
        JSON.stringify(wiederKlar),
    );
    check('Ohne: die Schaltfläche zeigt keinen aktiven Hintergrund', (await backgroundPressed(a)) === 'false');

    await a.click('#hintergrund-close');
}

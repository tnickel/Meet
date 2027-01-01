// Geräte und Hintergrund: das Fenster für Geräte, verweigerte Freigabe, Weichzeichner,
// Hintergrundbild, eigenes Bild, und ob die Wahl einen erneuten Beitritt überlebt.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { HINTERGRUND_STUFE } from './browser.mjs';
import { allTracksEnded, controlState, inRoom, picture, showsBody, showsFace, sleep, standsOut, tileState } from './helfer.mjs';

export const title = 'Geräte und Hintergrund';

// Was die Erkennung dieser Seite gerade macht (stufe, motor, Zeiten): steht in
// window.__meetHintergrund, von der Erkennung je Bild aktualisiert
const erkennung = (page) => page.evaluate(`JSON.stringify(window.__meetHintergrund ?? null)`).then((text) => JSON.parse(text));
const STUFE_NAME = HINTERGRUND_STUFE === 'modnet' ? 'modnet-gross' : 'mediapipe';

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

// Hat die Person auch nur einen Augenblick ihren echten Raum gezeigt? Merkt sich ab jetzt bei ihr
// jede Videospur, die zu den anderen hinausgeht (roh: direkt von der Kamera, ohne Erkennung) ...
const merkeGesendetes = (page) =>
    page.evaluate(`(() => {
        if (window.__gesendet) return void (window.__gesendet.length = 0);
        window.__gesendet = [];
        const merke = (track) => track?.kind === 'video' && window.__gesendet.push(track instanceof MediaStreamTrackGenerator ? 'fertig' : 'roh');
        const { addTransceiver } = RTCPeerConnection.prototype;
        RTCPeerConnection.prototype.addTransceiver = function (track, ...rest) { merke(track); return addTransceiver.call(this, track, ...rest); };
        const { replaceTrack } = RTCRtpSender.prototype;
        RTCRtpSender.prototype.replaceTrack = function (track) { merke(track); return replaceTrack.call(this, track); };
    })()`);
const gesendetes = (page) => page.evaluate('window.__gesendet.join()');
// ... und bei einer anderen alle 40 ms die Farbe in der Ecke ihres Bilds
const merkeEcken = (page, name) =>
    page.evaluate(`(() => {
        clearInterval(window.__eckenUhr);
        const ecken = (window.__ecken = []);
        const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 18 });
        const context = canvas.getContext('2d', { willReadFrequently: true });
        window.__eckenUhr = setInterval(() => {
            const video = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === ${JSON.stringify(name)})?.querySelector('video');
            if (!video?.srcObject || !video.videoWidth || video.readyState < 2) return;
            context.drawImage(video, 0, 0, 32, 18);
            const { data } = context.getImageData(2, 2, 4, 3);
            ecken.push([0, 1, 2].map((kanal) => Math.round(data.filter((_, i) => i % 4 === kanal).reduce((summe, wert) => summe + wert, 0) / (data.length / 4))));
        }, 40);
    })()`);
const ecken = (page) => page.evaluate('JSON.stringify(window.__ecken)').then((text) => JSON.parse(text));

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

    // ─── Mikrofon-Anzeige ───
    // Sie sagt, ob das Mikrofon etwas aufnimmt. Das Kunstmikrofon ist still, bis der Test
    // es laut schaltet (browser.mjs)
    const meterState = (page) =>
        page.evaluate(`({ satz: document.getElementById('mic-state').textContent, wert: Number(document.getElementById('mic-bars').getAttribute('aria-valuenow')), text: document.getElementById('mic-bars').getAttribute('aria-valuetext'), leuchtend: document.querySelectorAll('#mic-bars .lit').length, einschalten: !document.getElementById('mic-enable').hidden })`);
    await a.waitFor(`document.getElementById('mic-state').textContent.includes('ist still')`, { label: 'Anzeige: still' });
    const quiet = await meterState(a);
    check('Mikrofon-Anzeige: ein stilles Mikrofon zeigt weit unten an und sagt es', quiet.text === 'still' && quiet.leuchtend <= 4 && quiet.einschalten === false, JSON.stringify(quiet));

    await a.evaluate('window.__meetE2E.mikrofonLaut = true');
    await a.waitFor(`document.getElementById('mic-bars').getAttribute('aria-valuetext') === 'nimmt auf'`, { label: 'Anzeige: nimmt auf', timeout: 6000 });
    const loud = await meterState(a);
    check('Mikrofon-Anzeige: ein aufnehmendes Mikrofon schlägt deutlich aus und sagt es', loud.satz === 'Das Mikrofon nimmt etwas auf.' && loud.wert > 50 && loud.leuchtend > 12, JSON.stringify(loud));

    await a.evaluate('window.__meetE2E.mikrofonLaut = false');
    await a.waitFor(`document.getElementById('mic-state').textContent.includes('ist still')`, { label: 'Anzeige: wieder still', timeout: 6000 });
    check('Mikrofon-Anzeige: nach dem Schweigen fällt sie wieder ab', (await meterState(a)).leuchtend <= 4, JSON.stringify(await meterState(a)));

    await a.click('#settings-close');
    check('das Gerätefenster schließt über das Kreuz', !(await dialogOpen(a, 'settings-dialog')));

    // Ein ausgeschaltetes Mikrofon: Die Anzeige sagt es und schaltet es auf Wunsch ein
    await a.click('#toggle-mic');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'false'`, { label: 'Mikrofon aus' });
    await a.click('#toggle-settings');
    // Der Satz steht schon, bevor das Fenster aufgeht (die Messung beginnt im Klick): erst das Fenster abwarten
    await a.waitFor(`document.getElementById('settings-dialog').open`, { label: 'Gerätefenster offen bei ausgeschaltetem Mikrofon' });
    await a.waitFor(`document.getElementById('mic-state').textContent === 'Das Mikrofon ist ausgeschaltet.'`, { label: 'Anzeige: ausgeschaltet' });
    const off = await meterState(a);
    check('Mikrofon-Anzeige: ein ausgeschaltetes Mikrofon zeigt nichts an und bietet das Einschalten an', off.leuchtend === 0 && off.wert === 0 && off.text === 'ausgeschaltet' && off.einschalten === true, JSON.stringify(off));
    await a.click('#mic-enable');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'true'`, { label: '„Einschalten" schaltet das Mikrofon ein' });
    await a.waitFor(`document.getElementById('mic-state').textContent.includes('ist still')`, { label: 'Anzeige nach dem Einschalten' });
    check('Mikrofon-Anzeige: „Einschalten" macht das Mikrofon an, der Vorschlag verschwindet', (await meterState(a)).einschalten === false);

    // Das Fenster ist noch offen („Einschalten" schließt es nicht)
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
    check('„Erneut versuchen" holt die Geräte ein, der Hinweis verschwindet', true);
    // Das eigene Bild braucht nach dem Einschalten einen Augenblick bis zum ersten Bild
    await cara.page.waitFor(`(document.querySelector('#tiles .tile.local video')?.videoWidth ?? 0) > 0`, { label: 'Caras eigenes Bild läuft' });
    check('nach „Erneut versuchen" läuft das eigene Bild', true);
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
    // Im Gerätefenster sagt die Anzeige, dass kein Mikrofon in Gebrauch ist
    await david.page.click('#toggle-settings');
    await david.page.waitFor(`document.getElementById('settings-dialog').open`, { label: 'David: Gerätefenster offen' });
    await david.page.waitFor(`document.getElementById('mic-state').textContent === 'Kein Mikrofon in Gebrauch. Bitte die Freigabe im Browser prüfen.'`, { label: 'Anzeige: kein Mikrofon' });
    check('Mikrofon-Anzeige: ohne Mikrofon sagt sie, dass keines in Gebrauch ist', (await meterState(david.page)).leuchtend === 0);
    await david.page.click('#settings-close');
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

    // ─── Die Erkennung selbst ───
    // Die Erkennung sagt in window.__meetHintergrund, mit welcher Stufe sie rechnet und wie
    // lange sie je Bild braucht. Die Stufe steht für den Lauf fest (HINTERGRUND_STUFE in
    // browser.mjs), damit das Ergebnis nicht von der Grafikkarte des Rechners abhängt
    await a.waitFor(`(window.__meetHintergrund?.bilder ?? 0) > 10`, { label: 'Erkennung hat mehr als zehn Bilder gerechnet', timeout: 90_000 });
    const info = await erkennung(a);
    check('Weichzeichner: es rechnet die für den Lauf festgelegte Stufe', info?.motor === HINTERGRUND_STUFE && info.stufe === STUFE_NAME && info.wunsch === HINTERGRUND_STUFE, JSON.stringify(info));
    check('Weichzeichner: die Erkennung rechnet an jedem Bild in der Zeit, die ein flüssiges Bild braucht', info?.bilder > 10 && info.modellMs > 0 && info.bildMs > 0 && info.bildMs <= (HINTERGRUND_STUFE === 'modnet' ? 120 : 60), `Modell ${info?.modellMs} ms, Bild ${info?.bildMs} ms, ${info?.bilder} Bilder`);
    check('Weichzeichner: die Nachbearbeitung rechnet mit Gleitkomma an der Größe des Kamerabilds', info?.gleitkomma === true && info.bild === '640x360', JSON.stringify(info));
    // Das weiche Bild muss erst durch den Encoder und den Server zu Ben, und die Erkennung
    // muss sich erst einspielen: Auf einer stark belasteten Maschine dauert das länger als
    // die zwei Sekunden, die seenByBen wartet. Darum wird so lange neu gemessen, bis die
    // Schärfe gefallen ist (höchstens zehn Messungen). Fällt sie nie, schlägt die Prüfung an
    let weich = await seenByBen();
    let messungen = 1;
    for (; messungen < 10 && weich?.backgroundSharpness >= klar.backgroundSharpness * 0.5; messungen++) weich = await seenByBen();
    check(
        'Weichzeichner: die anderen sehen den Hintergrund weichgezogen, die Person bleibt unverändert',
        weich?.backgroundSharpness < klar.backgroundSharpness * 0.5 && showsFace(weich.face),
        `Schärfe des Hintergrunds vorher ${klar.backgroundSharpness}, nachher ${weich?.backgroundSharpness} nach ${messungen} ${messungen === 1 ? 'Messung' : 'Messungen'}; Gesicht ${weich?.face}`,
    );
    const weichBild = await tileState(ben, 'Anna');
    check('Weichzeichner: das Bild läuft weiter', weichBild?.videoWidth > 0 && weichBild.frames > 0, JSON.stringify(weichBild));
    check('Weichzeichner: die Wahl ändert nur das eigene Bild, nicht das der anderen', (await picture(a, 'Ben'))?.backgroundSharpness > 2, JSON.stringify(await picture(a, 'Ben')));

    // ─── Filter und Feineinstellung ───
    // Der Filter ist zu sehen, sobald das Fenster offen ist (am 01.01.2027 gemeldet: Er stand
    // unter dem eigenen Bild, und niemand fand ihn), und wer ihn wechselt, sieht gleich das eigene Bild
    const filter = JSON.parse(await a.evaluate(`(() => { const el = document.getElementById('hintergrund-stufe'); const r = el.getBoundingClientRect(); return JSON.stringify({ gerollt: document.getElementById('hintergrund-inhalt').scrollTop, zu: !document.getElementById('hintergrund-fein').open, sichtbar: r.top >= 0 && r.bottom <= innerHeight && el === document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), wert: el.value, hinweis: document.getElementById('hintergrund-stufe-hinweis').textContent }); })()`));
    check('Filter: im geöffneten Fenster ohne Rollen und Aufklappen zu sehen', filter.gerollt === 0 && filter.zu && filter.sichtbar && filter.wert === HINTERGRUND_STUFE && filter.hinweis.length > 0, JSON.stringify(filter));
    if (process.env.MEET_BILD) await a.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-offen.png'));
    await a.evaluate(`document.getElementById('hintergrund-stufe').dispatchEvent(new Event('change', { bubbles: true }))`);
    await a.waitFor(`document.getElementById('hintergrund-fein').open`, { label: 'Wechsel des Filters klappt das eigene Bild auf' });
    const fein = () =>
        a
            .evaluate(
                `JSON.stringify({ stand: document.getElementById('hintergrund-stand').textContent, breite: document.getElementById('hintergrund-bild').videoWidth, regler: document.querySelectorAll('#hintergrund-regler input').length, rand: document.getElementById('regler-rand').value, gemerkt: JSON.parse(localStorage.getItem('meet:hintergrund-regler') ?? 'null'), fehler: window.__meetHintergrund.fehler, bilder: window.__meetHintergrund.bilder })`,
            )
            .then((text) => JSON.parse(text));
    await a.waitFor(`/Bilder je Sekunde/.test(document.getElementById('hintergrund-stand').textContent) && document.getElementById('hintergrund-bild').videoWidth > 0`, { label: 'Feineinstellung zeigt das eigene Bild und die Leistung' });
    const offen = await fein();
    // Kopf und Fuß stehen fest: Auch ganz nach unten gerollt sind das Kreuz und die Schaltfläche
    // zum Übernehmen zu sehen (am 01.01.2027 gemeldet: aus dem Fenster kam man nicht mehr heraus)
    const ausgang = () =>
        a
            .evaluate(
                `(() => { const inhalt = document.getElementById('hintergrund-inhalt'); inhalt.scrollTop = inhalt.scrollHeight; const frei = (id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }; return JSON.stringify({ gerollt: inhalt.scrollTop > 0, kreuz: frei('hintergrund-close'), fertig: frei('hintergrund-fertig'), filter: frei('hintergrund-stufe'), vorgabe: frei('hintergrund-vorgabe'), breite: document.getElementById('hintergrund-dialog').scrollWidth <= document.getElementById('hintergrund-dialog').clientWidth, fenster: innerWidth + 'x' + innerHeight }); })()`,
            )
            .then((text) => JSON.parse(text));
    const unten = await ausgang();
    check('Feineinstellung, ganz nach unten gerollt: Kreuz, Filter und „Übernehmen und schließen" bleiben sichtbar', unten.gerollt && unten.filter && unten.kreuz && unten.fertig && unten.vorgabe && unten.breite, JSON.stringify(unten));
    if (process.env.MEET_BILD) await a.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-gerollt.png'));
    for (const [name, breite, hoehe] of [['Handy hochkant', 390, 700], ['Handy quer', 844, 390]]) {
        await a.setViewport(breite, hoehe, { phone: true });
        await sleep(300);
        const handy = await ausgang();
        check(`Feineinstellung, ${name}: Kreuz, Filter und „Übernehmen und schließen" bleiben auch gerollt sichtbar`, handy.gerollt && handy.filter && handy.kreuz && handy.fertig && handy.vorgabe && handy.breite, JSON.stringify(handy));
        if (process.env.MEET_BILD) await a.screenshot(process.env.MEET_BILD.replace(/\.png$/, `-${breite}.png`));
    }
    await a.setViewport(1280, 820);
    await sleep(300);
    await a.click('#hintergrund-werte');
    await a.waitFor(`document.getElementById('hintergrund-werte').textContent === 'Werte kopiert'`, { label: 'Bestätigung an „Werte kopieren"' });
    await a.click('#hintergrund-werte');
    await a.waitFor(`document.getElementById('hintergrund-werte').textContent === 'Werte kopieren'`, { label: 'Bestätigung endet auch nach zwei Klicks', timeout: 8000 });
    const kopie = JSON.parse(await a.evaluate('window.__meetE2E.kopie'));
    check('Feineinstellung: „Werte kopieren" bestätigt den Klick und kopiert Regler und Stufe', kopie.regler?.bewegung === 22 && kopie.regler.person === 70 && kopie.wahl === HINTERGRUND_STUFE, JSON.stringify(kopie));
    check('Feineinstellung: zeigt das eigene Bild, sechs Regler und was gerade rechnet', offen.breite > 0 && offen.regler === 6 && offen.stand.startsWith(HINTERGRUND_STUFE === 'modnet' ? 'Es rechnet: Stark' : 'Es rechnet: Klein'), JSON.stringify(offen));
    await a.evaluate(`(() => { const regler = document.getElementById('regler-rand'); regler.value = 40; regler.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(1000);
    const gestellt = await fein();
    check('Feineinstellung: ein Regler wird gemerkt, die Erkennung rechnet ohne Fehler weiter', gestellt.gemerkt?.rand === 40 && gestellt.bilder > offen.bilder && gestellt.fehler === offen.fehler, JSON.stringify(gestellt));
    if (process.env.MEET_BILD) await a.screenshot(process.env.MEET_BILD);
    await a.evaluate(`localStorage.removeItem('meet:hintergrund-regler'); document.getElementById('regler-rand').value = 0; document.getElementById('regler-rand').dispatchEvent(new Event('input', { bubbles: true }))`);
    // Umschalten im laufenden Bild. Ohne Grafikkarte rechnet die feine Stufe Sekunden je Bild;
    // hier zählt nur, dass sie rechnet
    const stufeWaehlen = (wert) => a.evaluate(`(() => { const wahl = document.getElementById('hintergrund-stufe'); wahl.value = '${wert}'; wahl.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await stufeWaehlen('mediapipe-fein');
    await a.waitFor(`window.__meetHintergrund.stufe === 'mediapipe-fein'`, { label: 'feine Stufe geladen', timeout: 90_000 });
    const vorher = await erkennung(a);
    await a.waitFor(`window.__meetHintergrund.bilder > ${vorher.bilder + 1}`, { label: 'feine Stufe rechnet', timeout: 60_000 });
    const umgeschaltet = await erkennung(a);
    check('Feineinstellung: die Stufe „Fein" lässt sich im laufenden Bild wählen und rechnet ohne Fehler', umgeschaltet.stufe === 'mediapipe-fein' && umgeschaltet.fehler === vorher.fehler, JSON.stringify(umgeschaltet));
    // ─── Fertige Lösungen ───
    // Jede lässt sich im laufenden Bild wählen, rechnet selbst und lässt den Raum nicht durch
    const fertige = JSON.parse(await a.evaluate(`JSON.stringify([...document.querySelectorAll('#hintergrund-stufe optgroup[label="Fertige Lösungen"] option')].map((option) => option.value))`));
    check('Feineinstellung: bietet fertige Lösungen zum Vergleichen an', fertige.length >= 4, fertige.join());
    for (const wert of fertige) {
        await stufeWaehlen(wert);
        await a.waitFor(`window.__meetHintergrund.stufe === '${wert}' && document.getElementById('hintergrund-status').hidden`, { label: `${wert} geladen`, timeout: 90_000 });
        const erst = await erkennung(a);
        await a.waitFor(`window.__meetHintergrund.bilder > ${erst.bilder + 5}`, { label: `${wert} rechnet`, timeout: 60_000 });
        let fremd = await seenByBen();
        for (let i = 0; i < 5 && fremd?.backgroundSharpness >= klar.backgroundSharpness * 0.5; i++) fremd = await seenByBen();
        const jetzt = await erkennung(a);
        const graue = await a.evaluate(`document.querySelectorAll('#hintergrund-regler input:disabled').length`);
        check(
            `fertige Lösung „${wert}": rechnet ohne Fehler, die anderen sehen den Raum nur weichgezogen, die Regler der eigenen Erkennung sind grau`,
            jetzt.stufe === wert && !jetzt.ersatz && jetzt.fehler === erst.fehler && fremd?.backgroundSharpness < klar.backgroundSharpness * 0.5 && graue === (wert === 'litematte' ? 6 : 5),
            JSON.stringify({ jetzt, schaerfe: fremd?.backgroundSharpness, graue }),
        );
        // Der Regler für den Weichzeichner gilt auch hier, ohne dass etwas neu lädt
        await a.evaluate(`(() => { const regler = document.getElementById('regler-unschaerfe'); regler.value = 20; regler.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await a.waitFor(`window.__meetHintergrund.bilder > ${jetzt.bilder + 3}`, { label: `${wert} rechnet mit stärkerem Weichzeichner`, timeout: 60_000 });
        check(`fertige Lösung „${wert}": rechnet nach dem Verstellen des Weichzeichners ohne Fehler weiter`, (await erkennung(a)).fehler === erst.fehler);
        await a.evaluate(`localStorage.removeItem('meet:hintergrund-regler'); document.getElementById('regler-unschaerfe').value = 12; document.getElementById('regler-unschaerfe').dispatchEvent(new Event('input', { bubbles: true }))`);
        // Kamera aus und wieder an: Der Filter bleibt geladen und rechnet an ihr weiter
        await merkeGesendetes(a);
        for (const an of ['false', 'true']) {
            await a.evaluate(`document.getElementById('toggle-camera').click()`);
            await a.waitFor(`document.getElementById('toggle-camera').getAttribute('aria-pressed') === '${an}'`, { label: `${wert}: Kamera ${an === 'true' ? 'an' : 'aus'}`, timeout: 60_000 });
        }
        const danach = await erkennung(a);
        await a.waitFor(`window.__meetHintergrund.bilder > ${danach.bilder + 5}`, { label: `${wert} rechnet nach dem Wiedereinschalten der Kamera`, timeout: 60_000 });
        const bild = await seenByBen();
        check(
            `fertige Lösung „${wert}": rechnet nach „Kamera aus" und „an" weiter, ohne dass der Raum zu sehen war`,
            (await gesendetes(a)) === 'fertig' && (await erkennung(a)).fehler === erst.fehler && bild?.backgroundSharpness < klar.backgroundSharpness * 0.5,
            JSON.stringify({ gesendet: await gesendetes(a), vorher: erst.fehler, jetzt: await erkennung(a), schaerfe: bild?.backgroundSharpness }),
        );
        if (process.env.MEET_BILD && wert === 'litematte') {
            await a.evaluate(`document.getElementById('hintergrund-fein').scrollIntoView({ block: 'start' })`);
            await a.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-fertig.png'));
        }
    }
    await stufeWaehlen(HINTERGRUND_STUFE);
    await a.waitFor(`window.__meetHintergrund.stufe === '${STUFE_NAME}' && document.getElementById('hintergrund-status').hidden`, { label: 'festgelegte Stufe wieder geladen', timeout: 90_000 });
    // Die drei Wege hinaus, jeweils gerollt und mit offener Feineinstellung. Danach geht das
    // Fenster für die nächsten Prüfungen wieder auf
    const offenWieder = async () => {
        await a.click('#toggle-hintergrund');
        await a.waitFor(`document.getElementById('hintergrund-dialog').open`);
        await ausgang();
    };
    await ausgang();
    await a.click('#hintergrund-fertig');
    check('„Übernehmen und schließen" schließt das Fenster', !(await dialogOpen(a, 'hintergrund-dialog')));
    await offenWieder();
    await a.click('#hintergrund-close');
    check('das Kreuz schließt das Fenster auch in gerolltem Zustand', !(await dialogOpen(a, 'hintergrund-dialog')));
    await offenWieder();
    await a.press('Escape');
    check('Escape schließt das Fenster', !(await dialogOpen(a, 'hintergrund-dialog')));
    await offenWieder();
    for (const type of ['mousePressed', 'mouseReleased']) await a.connection.send('Input.dispatchMouseEvent', { type, x: 8, y: 300, button: 'left', clickCount: 1 });
    await sleep(200);
    check('ein Klick neben das Fenster schließt es', !(await dialogOpen(a, 'hintergrund-dialog')));
    await offenWieder();
    await a.evaluate(`document.getElementById('hintergrund-fein').open = false`);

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
    // MODNet (starke Stufe) nimmt auch den Körper der Zeichnung als Person. MediaPipe (schwache
    // Stufe) sieht in ihr nur Gesicht und Haare: der Pullover schimmert durch. Das ist eine
    // Grenze der Zeichnung, kein Mensch; gemessen am 14.12.2026. Steht hier, damit eine
    // Änderung auffällt
    check(
        HINTERGRUND_STUFE === 'modnet' ? 'Hintergrundbild „Ozean": die starke Stufe lässt auch den Pullover stehen' : 'Hintergrundbild „Ozean": die schwache Stufe lässt den gezeichneten Pullover durchschimmern (bekannt)',
        HINTERGRUND_STUFE === 'modnet' ? Boolean(ozean && showsBody(ozean.body)) : true,
        `Pullover ${ozean?.body} vor Hintergrund ${ozean?.background}`,
    );

    // ─── Versagt die Erkennung, bleibt der Raum verborgen ───
    // Die Erkennung wird zum Versagen an jedem Bild gezwungen. Dann darf das Kamerabild nicht
    // unverändert durchrutschen: Die anderen sähen sonst den Raum. Sie sehen das letzte Bild
    // weiter, und diese Person bekommt einen Hinweis
    a.ignoreErrors(/Meet: Versagen nachgestellt \(Test\)/);
    a.ignoreErrors(/Meet: Hintergrund konnte für dieses Bild nicht gerechnet werden/);
    await a.evaluate('window.__meetHintergrundStoerung = true');
    await a.waitFor(`!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes('Der Hintergrund funktioniert gerade nicht')`, { label: 'Hinweis: Hintergrund versagt', timeout: 20_000 });
    check('versagende Erkennung: die Person bekommt einen Hinweis', true);
    const eingefroren = await tileState(ben, 'Anna');
    const letztes = await picture(ben, 'Anna');
    check(
        'versagende Erkennung: die anderen bekommen kein neues Bild und sehen weiter den Hintergrund, nicht den Raum',
        eingefroren?.frames <= 2 && letztes?.background[2] - letztes?.background[0] > 60 && letztes.backgroundSharpness < 3,
        `${JSON.stringify(eingefroren)}; Hintergrund ${letztes?.background}, Schärfe ${letztes?.backgroundSharpness}`,
    );
    await a.evaluate('window.__meetHintergrundStoerung = false');
    await a.waitFor(`document.getElementById('banner').hidden`, { label: 'Hinweis weg, die Erkennung rechnet wieder', timeout: 20_000 });
    const wiederLaufend = await tileState(ben, 'Anna');
    check('versagende Erkennung: nach dem Ende der Störung läuft das Bild wieder, der Hinweis verschwindet', wiederLaufend?.frames > 5, JSON.stringify(wiederLaufend));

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
    // Die Wahl steht im Browser-Speicher und gilt nach dem Verlassen wieder. Der Zustand der
    // Erkennung von vor dem Verlassen bleibt in der Seite stehen, bis die neue Erkennung ihren
    // eigenen hinstellt: merken, um den neuen von ihm zu unterscheiden
    await a.evaluate('window.__meetHintergrundVorher = window.__meetHintergrund');
    // Annas Raum ist rot, ihr Hintergrundbild blau: Kein einziges rotes Bild darf ankommen
    const rot = ([red, , blue]) => red - blue > 20;
    await merkeGesendetes(a);
    await merkeEcken(ben, 'Anna');
    await t.leave(a);
    await ben.waitFor(`document.querySelectorAll('#tiles .tile').length === 1`);
    await a.type('#code-input', meeting.code);
    await a.click('#join-button');
    await inRoom(a);
    await a.waitFor(`document.getElementById('toggle-hintergrund').getAttribute('aria-pressed') === 'true'`, { label: 'Hintergrund nach erneutem Beitritt', timeout: 90_000 });
    check('der gewählte Hintergrund gilt nach dem Verlassen wieder', (await backgroundPressed(a)) === 'true');
    // Der erneute Beitritt richtet die Erkennung in derselben Seite zum zweiten Mal ein: Sie
    // muss wieder mit der festgelegten Stufe rechnen (am 14.12.2026 wich sie dabei stillschweigend
    // auf MediaPipe aus, weil die Rechenbibliothek ihr Grafikgerät nicht ein zweites Mal nahm)
    await a.waitFor(`window.__meetHintergrund !== window.__meetHintergrundVorher && (window.__meetHintergrund?.bilder ?? 0) > 3`, { label: 'Erkennung rechnet nach dem erneuten Beitritt', timeout: 90_000 });
    const wieder = await erkennung(a);
    check('nach dem erneuten Beitritt rechnet die Erkennung wieder mit der festgelegten Stufe, ohne Fehler', wieder?.motor === HINTERGRUND_STUFE && wieder.stufe === STUFE_NAME && wieder.fehler === 0, JSON.stringify(wieder));
    const wiederEigen = await seenByBen();
    check(
        'nach dem erneuten Beitritt kommt wieder das eigene Bild als Hintergrund an',
        wiederEigen?.background.every((channel, index) => Math.abs(channel - own[index]) <= 25) && standsOut(wiederEigen.face, wiederEigen.background),
        JSON.stringify(wiederEigen),
    );

    const beitritt = await ecken(ben);
    check('beim Beitritt geht nie das rohe Kamerabild hinaus', (await gesendetes(a)) === 'fertig', await gesendetes(a));
    check('beim Beitritt sehen die anderen vom ersten Bild an den Hintergrund, nicht den Raum', beitritt.length > 5 && !beitritt.some(rot), `${beitritt.length} Bilder, zuerst ${beitritt[0]}, rot: ${beitritt.filter(rot).length}`);

    // Kamera aus und wieder an: Auch dabei darf der Raum nicht durchblitzen
    const kamera = async (an) => {
        await a.click('#toggle-camera');
        await a.waitFor(`document.getElementById('toggle-camera').getAttribute('aria-pressed') === '${an}'`, { label: `Kamera ${an ? 'an' : 'aus'}`, timeout: 60_000 });
    };
    await merkeGesendetes(a);
    await merkeEcken(ben, 'Anna');
    await kamera(false);
    const anfang = Date.now();
    await kamera(true);
    const dauer = Date.now() - anfang;
    const nachKamera = await seenByBen();
    const wechsel = await ecken(ben);
    check('Kamera aus und wieder an: kein rohes Kamerabild, kein Bild vom Raum', !/roh/.test(await gesendetes(a)) && wechsel.length > 5 && !wechsel.some(rot), `gesendet: ${await gesendetes(a)}; rot: ${wechsel.filter(rot).length} von ${wechsel.length}`);
    check('Kamera aus und wieder an: der Hintergrund ist gleich wieder da', nachKamera?.background.every((channel, index) => Math.abs(channel - own[index]) <= 25) && (await tileState(ben, 'Anna'))?.frames > 5, `${JSON.stringify(nachKamera)}, nach ${dauer} ms`);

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

    // Der Hintergrund kommt erst dazu, als die Kamera aus ist
    await a.click('#hintergrund-close');
    await kamera(false);
    await a.click('#toggle-hintergrund');
    await a.waitFor(`document.getElementById('hintergrund-dialog').open`);
    await choose(a, 'Eigenes Bild');
    await settled(a, 'Eigenes Bild');
    await a.click('#hintergrund-close');
    await merkeGesendetes(a);
    await merkeEcken(ben, 'Anna');
    await kamera(true);
    const dazu = await seenByBen();
    const dazuEcken = await ecken(ben);
    check(
        'Hintergrund bei ausgeschalteter Kamera gewählt: Beim Einschalten sehen die anderen nur ihn',
        !/roh/.test(await gesendetes(a)) && dazu?.background.every((channel, index) => Math.abs(channel - own[index]) <= 25) && !dazuEcken.some(rot),
        `gesendet: ${await gesendetes(a)}; ${JSON.stringify(dazu)}; rot: ${dazuEcken.filter(rot).length} von ${dazuEcken.length}`,
    );

    // ─── Der Hintergrund lädt lange ───
    // Fritz hat eine langsame Leitung: Die Dateien der Erkennung kommen erst, wenn der Test sie
    // freigibt. So lange bleibt seine Kamera aus, und er erfährt, warum
    const fritz = await t.open('Fritz', {
        url: `${env.baseUrl}/${meeting.code}`,
        hue: 0,
        init: `localStorage.setItem('meet:hintergrund', '{"typ":"bild","id":"ozean"}'); { const echt = window.fetch; const frei = new Promise((weiter) => (window.__freigeben = weiter)); window.fetch = async (...args) => { if (/\\/hintergrund\\//.test(String(args[0]?.url ?? args[0]))) { window.__gehalten = true; await frei; if (sessionStorage.getItem('kaputt')) throw new TypeError('Failed to fetch'); } return echt(...args); }; }`,
    });
    const f = fritz.page;
    const warten = async () => {
        await f.waitFor(`/Hintergrund wird geladen/.test(document.getElementById('banner').textContent) && !document.getElementById('banner').hidden`, { label: 'Hinweis, dass der Hintergrund lädt', timeout: 30_000 });
        await f.waitFor('window.__gehalten === true', { label: 'Dateien der Erkennung zurückgehalten', timeout: 30_000 });
    };
    await f.type('#name-input', 'Fritz');
    await f.click('#join-button');
    await inRoom(f);
    await warten();
    await merkeGesendetes(f);
    check('langsame Leitung: Die Kamera wartet auf den Hintergrund, die anderen sehen so lange den Anfangsbuchstaben', (await tileState(ben, 'Fritz'))?.noVideo === true && (await controlState(f, 'toggle-camera')).pressed === 'false' && (await controlState(f, 'toggle-mic')).pressed === 'true');
    if (process.env.MEET_BILD) await f.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-wartet.png'));
    // Ein Klick auf „Kamera" ändert daran nichts
    await f.click('#toggle-camera');
    await sleep(500);
    check('langsame Leitung: Auch ein Klick auf „Kamera" schickt nicht das rohe Bild hinaus', (await gesendetes(f)) === '');
    await f.evaluate('window.__freigeben()');
    await f.waitFor(`document.getElementById('toggle-camera').getAttribute('aria-pressed') === 'true'`, { label: 'Kamera an, sobald der Hintergrund da ist', timeout: 60_000 });
    await ben.waitFor(`[...document.querySelectorAll('#tiles .tile')].some((el) => el.querySelector('.tile-name').textContent === 'Fritz' && !el.classList.contains('no-video'))`, { label: 'Fritz ist zu sehen' });
    check('langsame Leitung: Sobald der Hintergrund da ist, geht die Kamera von selbst an, mit ihm', (await gesendetes(f)) === 'fertig' && (await f.evaluate(`document.getElementById('banner').hidden`)), await gesendetes(f));

    // Beim nächsten Mal will er nicht warten
    await f.goto(`${env.baseUrl}/${meeting.code}`);
    await f.waitFor('document.readyState === "complete" && !!document.getElementById("name-input")', { label: 'Fritz: Einstiegsseite' });
    await f.type('#name-input', 'Fritz');
    await f.click('#join-button');
    await inRoom(f);
    await warten();
    await f.evaluate(`[...document.querySelectorAll('#banner button')].find((el) => el.textContent === 'Kamera ohne Hintergrund').click()`);
    await f.waitFor(`document.getElementById('toggle-camera').getAttribute('aria-pressed') === 'true'`, { label: 'Kamera ohne Hintergrund an', timeout: 20_000 });
    const ohne = await tileState(ben, 'Fritz');
    check('langsame Leitung: „Kamera ohne Hintergrund" schaltet die Kamera gleich ein', ohne?.noVideo === false && ohne.frames > 5 && (await backgroundPressed(f)) === 'false', JSON.stringify(ohne));
    await f.evaluate('window.__freigeben()');
    await sleep(3000);
    const spaeter = await tileState(ben, 'Fritz');
    check('langsame Leitung: Der später geladene Hintergrund bleibt aus, das Bild läuft weiter', spaeter?.frames > 5 && (await backgroundPressed(f)) === 'false' && (await picture(ben, 'Fritz'))?.backgroundSharpness > 2, JSON.stringify([spaeter, await picture(ben, 'Fritz')]));

    // Und wenn die Dateien gar nicht kommen: Die Kamera bleibt aus, statt den Raum zu zeigen
    f.ignoreErrors(/Meet: |Hintergrund: |Failed to fetch/);
    await f.evaluate(`sessionStorage.setItem('kaputt', '1')`);
    await f.goto(`${env.baseUrl}/${meeting.code}`);
    await f.type('#name-input', 'Fritz');
    await f.click('#join-button');
    await inRoom(f);
    await warten();
    // Währenddessen verlassen: Die Kamera wird gleich frei, nicht erst nach dem Laden
    await t.leave(f);
    check('langsame Leitung: Wer vorher verlässt, dessen Kamera ist gleich wieder frei', (await allTracksEnded(f)).live === 0, JSON.stringify(await allTracksEnded(f)));
    await merkeGesendetes(f);
    await f.evaluate('window.__freigeben()');
    await f.type('#code-input', meeting.code);
    await f.click('#join-button');
    await inRoom(f);
    await f.waitFor(`/lässt sich nicht einrichten/.test(document.getElementById('banner').textContent) && !document.getElementById('banner').hidden`, { label: 'Hinweis, dass der Hintergrund nicht lädt', timeout: 60_000 });
    await sleep(500);
    check('Hintergrund lädt nicht: Die Kamera bleibt aus, ein Hinweis sagt es', (await gesendetes(f)) === '' && (await controlState(f, 'toggle-camera')).pressed === 'false' && (await tileState(ben, 'Fritz'))?.noVideo === true);
    await f.evaluate(`[...document.querySelectorAll('#banner button')].find((el) => el.textContent === 'Kamera ohne Hintergrund').click()`);
    await f.waitFor(`document.getElementById('toggle-camera').getAttribute('aria-pressed') === 'true' && document.getElementById('banner').hidden`, { label: 'Kamera ohne Hintergrund an', timeout: 20_000 });
    check('Hintergrund lädt nicht: „Kamera ohne Hintergrund" schaltet sie ein', (await tileState(ben, 'Fritz'))?.frames > 5);
    await t.close(fritz);

    // ─── Standardfilter ohne brauchbare Grafikkarte ───
    // Emil hat beim letzten Mal den Weichzeichner gewählt und keinen Filter von Hand. Sein Browser
    // bietet keine Grafikkarte an: Dann läuft kein Hintergrund, und er muss es gleich erfahren, denn
    // die anderen sehen seinen echten Raum
    const emil = await t.open('Emil', {
        url: `${env.baseUrl}/${meeting.code}`,
        init: `Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => undefined }); localStorage.setItem('meet:hintergrund', '{"typ":"weichzeichner"}');`,
    });
    const e = emil.page;
    await e.evaluate(`localStorage.removeItem('meet:hintergrund-stufe')`);
    await e.type('#name-input', 'Emil');
    await e.click('#join-button');
    await inRoom(e);
    await e.waitFor(`/echten Raum/.test(document.getElementById('banner').textContent) && !document.getElementById('banner').hidden`, { label: 'Hinweis auf die fehlende Grafikkarte', timeout: 30_000 });
    check('Standardfilter ohne Grafikkarte: beim Beitritt sagt ein Hinweis, dass der echte Raum zu sehen ist', (await backgroundPressed(e)) === 'false', await e.evaluate(`document.getElementById('banner').textContent`));
    if (process.env.MEET_BILD) await e.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-schwach-beitritt.png'));
    await e.evaluate(`[...document.querySelectorAll('#banner button')].find((el) => el.textContent === 'Filter wählen').click()`);
    await e.waitFor(`document.getElementById('hintergrund-dialog').open && document.querySelectorAll('#hintergrund-grid .hintergrund-wahl').length > 3`, { label: '„Filter wählen" öffnet die Auswahl' });
    const schwach = JSON.parse(await e.evaluate(`JSON.stringify({ filter: document.getElementById('hintergrund-stufe').value, hinweis: document.getElementById('hintergrund-stufe-hinweis').textContent })`));
    check('Standardfilter ohne Grafikkarte: im Fenster steht, warum er aus ist, „Ohne" ist gewählt', schwach.filter === 'standard' && /^Aus: .*LiteMatte/.test(schwach.hinweis) && (await chosen(e, 'Ohne')) === 'true', JSON.stringify(schwach));
    await choose(e, 'Studio');
    await e.waitFor(`!document.getElementById('hintergrund-message').hidden`, { label: 'Hinweis im Fenster', timeout: 30_000 });
    check('Standardfilter ohne Grafikkarte: auch eine neue Wahl bleibt aus, mit Hinweis im Fenster', /echten Raum/.test(await e.evaluate(`document.getElementById('hintergrund-message').textContent`)) && (await chosen(e, 'Ohne')) === 'true');
    if (process.env.MEET_BILD) await e.screenshot(process.env.MEET_BILD.replace(/\.png$/, '-schwach-fenster.png'));
    await e.evaluate(`(() => { const wahl = document.getElementById('hintergrund-stufe'); wahl.value = 'litematte'; wahl.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await e.waitFor(`window.__meetHintergrund?.stufe === 'litematte' && window.__meetHintergrund.bilder > 3`, { label: 'LiteMatte rechnet bei Emil', timeout: 60_000 });
    await settled(e, 'Studio');
    check('Standardfilter ohne Grafikkarte: mit einem anderen Filter kommt der gewünschte Hintergrund', (await backgroundPressed(e)) === 'true' && (await e.evaluate(`document.getElementById('hintergrund-message').hidden`)) === true);
    await t.close(emil);
}

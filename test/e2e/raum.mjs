// Der Meeting-Raum mit zwei Personen: Bild und Ton in beide Richtungen, Schaltflächen,
// Bildschirm teilen (mit Vollbild), Chat, Tastaturkürzel, Verlassen und erneutes Betreten.

import { allTracksEnded, controlState, inRoom, screenState, sleep, tileState } from './helfer.mjs';

export const title = 'Meeting-Raum';

const pressed = (page, id) => page.evaluate(`document.getElementById('${id}').getAttribute('aria-pressed')`);
const tilesOn = (page) => page.evaluate(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen) .tile-name')].map((el) => el.textContent).sort()`);
// Wer im Meeting-Server des Raums ist, alphabetisch
const inMeetingOn = (env, code) =>
    env
        .participants(code)
        .then((list) => list.map((participant) => participant.name).sort().join());

export async function run({ env, t, check }) {
    const meeting = await env.createMeeting({ title: 'Teambesprechung', minutes: 30 });
    const link = `${env.baseUrl}/${meeting.code}`;
    const anna = await t.enter('Anna', meeting.code);
    const { page: a } = anna;

    // ─── Allein im Raum ───
    check(
        'allein im Raum: ein Hinweis sagt, wie die anderen beitreten',
        await a.evaluate(`!document.getElementById('alone-hint').hidden && /noch allein im Raum/.test(document.querySelector('.alone-text').textContent)`),
    );
    await a.click('#alone-copy');
    await a.waitFor(`document.getElementById('alone-copy').textContent.includes('Link kopiert')`, { label: 'Bestätigung an „Link kopieren"' });
    check('allein im Raum: „Link kopieren" kopiert den Einladungslink', (await a.evaluate('window.__meetE2E.kopie')) === link, await a.evaluate('window.__meetE2E.kopie'));
    await a.click('#room-code');
    await a.waitFor(`document.getElementById('room-code').title === 'Einladungslink kopiert'`, { label: 'Bestätigung an der Meeting-Zahl' });
    check(
        'die Meeting-Zahl in der Kopfzeile kopiert ebenfalls den Link und zeigt ein Häkchen',
        (await a.evaluate('window.__meetE2E.kopie')) === link && (await a.evaluate(`document.querySelector('#room-code .icon path').getAttribute('d')`)) === 'M5 12.5l4.5 4.5L19 7',
        JSON.stringify({ kopie: await a.evaluate('window.__meetE2E.kopie'), title: await a.evaluate(`document.getElementById('room-code').title`) }),
    );

    const ben = await t.enter('Ben', meeting.code);
    const { page: b } = ben;
    await a.waitFor('document.getElementById("alone-hint").hidden', { label: 'Anna ist nicht mehr allein' });
    check('kommt jemand dazu, verschwindet der Hinweis', true);

    check('die Kopfzeile nennt die Meeting-Zahl', (await a.evaluate(`document.getElementById('room-code').textContent`)) === meeting.code);
    const header = (page, id) => page.evaluate(`document.getElementById('${id}').textContent`);
    check('die Kopfzeile nennt die Restzeit mit Ende', /Uhr · noch 30 min/.test(await header(a, 'room-time')), await header(a, 'room-time'));

    await a.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`, { label: 'Anna sieht zwei Kacheln' });
    await b.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`, { label: 'Ben sieht zwei Kacheln' });
    check('die Kopfzeile zählt die Personen', /2 \/ 5/.test(await header(a, 'room-people')) && /2 \/ 5/.test(await header(b, 'room-people')), `${await header(a, 'room-people')} / ${await header(b, 'room-people')}`);
    check('beide sehen beide mit Namen', (await tilesOn(a)).join() === 'Anna,Ben' && (await tilesOn(b)).join() === 'Anna,Ben', `${(await tilesOn(a)).join()} / ${(await tilesOn(b)).join()}`);

    // „Du" steht nur an der eigenen Kachel (Name:Markierung)
    const youMarks = (page) => page.evaluate(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].map((el) => el.querySelector('.tile-name').textContent + ':' + (el.querySelector('.tile-you').hidden ? '–' : el.querySelector('.tile-you').textContent)).sort()`);
    check('„Du" steht an der eigenen Kachel und nur dort', (await youMarks(a)).join() === 'Anna:Du,Ben:–' && (await youMarks(b)).join() === 'Anna:–,Ben:Du', `${(await youMarks(a)).join()} / ${(await youMarks(b)).join()}`);

    // ─── Lesbarkeit der Schaltflächen ───
    // Der Kontrast von weißer Schrift auf der Fläche, gerechnet aus den Farben, die der
    // Browser tatsächlich zeigt. Verlangt für Schrift dieser Größe: mindestens 4,5 : 1
    const contrast = await a.evaluate(`(() => {
        const lum = (farbe) => { const [r, g, bl] = farbe.match(/[\\d.]+/g).map(Number); const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl); };
        const between = (x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        const white = lum('rgb(255, 255, 255)');
        const ends = getComputedStyle(document.getElementById('join-button')).backgroundImage.match(/rgb\\([^)]*\\)/g) || [];
        const leave = getComputedStyle(document.getElementById('leave'));
        const you = getComputedStyle(document.querySelector('.tile-you:not([hidden])'));
        return {
            primary: ends.map((farbe) => between(white, lum(farbe))),
            leave: between(white, lum(leave.backgroundColor)),
            leaveIsWhite: leave.color === 'rgb(255, 255, 255)',
            you: between(lum(you.color), lum(you.backgroundColor)),
        };
    })()`);
    check(
        'weiße Schrift auf der Haupt-Schaltfläche ist gut lesbar (mindestens 4,5 : 1, am gesamten Verlauf)',
        contrast.primary.length === 2 && contrast.primary.every((ratio) => ratio >= 4.5),
        JSON.stringify(contrast),
    );
    check('weiße Schrift auf „Verlassen" ist gut lesbar (mindestens 4,5 : 1)', contrast.leaveIsWhite && contrast.leave >= 4.5, JSON.stringify(contrast));
    check('das „Du" ist auf seinem Schild gut lesbar (mindestens 4,5 : 1)', contrast.you >= 4.5, JSON.stringify(contrast));

    const own = await tileState(a, 'Anna');
    check('das eigene Bild läuft', own?.playing && own.videoWidth > 0 && own.frames > 0, JSON.stringify(own));
    const toBen = await tileState(b, 'Anna');
    check('das Bild der anderen kommt an', toBen?.playing && toBen.videoWidth > 0 && toBen.frames > 0, JSON.stringify(toBen));
    const toAnna = await tileState(a, 'Ben');
    check('das Bild der anderen kommt an (Richtung zwei)', toAnna?.playing && toAnna.frames > 0, JSON.stringify(toAnna));
    check('der Ton der anderen kommt an', (await tileState(a, 'Ben'))?.audioLive === true && (await tileState(b, 'Anna'))?.audioLive === true);

    const serverSide = (await env.participants(meeting.code)).map((participant) => participant.name).sort();
    check('der Meeting-Server führt beide Teilnehmer', serverSide.join() === 'Anna,Ben', serverSide.join());

    // Der Hinweis beim Daraufzeigen (title) ersetzt die Aufschrift dort, wo sie fehlt:
    // unter 960 px Breite zeigen die Schaltflächen nur ihr Symbol
    const purposes = await a.evaluate(`Object.fromEntries([...document.querySelectorAll('.control:not([hidden])')].map((el) => [el.id, el.title]))`);
    check(
        'jede Bedienschaltfläche trägt ihren Zweck als Hinweis, auch wo die Aufschrift fehlt',
        Object.values(purposes).length >= 6 && Object.values(purposes).every(Boolean) && purposes['toggle-screen'] === 'Bildschirm teilen · Strg + Umschalt + B' && purposes.leave === 'Meeting verlassen · Strg + Umschalt + V',
        JSON.stringify(purposes),
    );

    // ─── Mikrofon und Kamera ───
    await a.click('#toggle-mic');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'false'`, { label: 'Mikrofon aus' });
    await sleep(800);
    const micOff = await controlState(a, 'toggle-mic');
    const titleOff = await a.evaluate(`document.getElementById('toggle-mic').title`);
    check('Mikrofon aus: die Schaltfläche zeigt „Mikrofon aus", rot, nicht gedrückt', micOff.pressed === 'false' && micOff.off === true && micOff.label === 'Mikrofon aus', JSON.stringify(micOff));
    check('Mikrofon aus: die anderen sehen das Stumm-Symbol', (await tileState(b, 'Anna'))?.muted === true);
    await a.click('#toggle-mic');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'true'`);
    await sleep(800);
    const micOn = await controlState(a, 'toggle-mic');
    const titleOn = await a.evaluate(`document.getElementById('toggle-mic').title`);
    check('der Hinweis der Schaltfläche folgt ihrem Zustand: „Mikrofon aus" / „Mikrofon" (mit dem Tastaturkürzel)', titleOff === 'Mikrofon aus · Strg + D' && titleOn === 'Mikrofon · Strg + D', `${titleOff} / ${titleOn}`);
    check('Mikrofon wieder an: Schaltfläche normal, Ton fließt wieder', micOn.pressed === 'true' && micOn.off === false && micOn.label === 'Mikrofon' && (await tileState(b, 'Anna'))?.audioLive === true && (await tileState(b, 'Anna'))?.muted === false, JSON.stringify(micOn));

    await a.click('#toggle-camera');
    await sleep(1200);
    const cameraOff = await controlState(a, 'toggle-camera');
    check('Kamera aus: die Schaltfläche zeigt „Kamera aus", rot', cameraOff.pressed === 'false' && cameraOff.off === true && cameraOff.label === 'Kamera aus', JSON.stringify(cameraOff));
    const cameraOffSelf = await tileState(a, 'Anna');
    check('Kamera aus: das eigene Bild wird zum Anfangsbuchstaben', cameraOffSelf?.noVideo === true && cameraOffSelf?.avatar === 'A' && cameraOffSelf?.label === 'Anna', JSON.stringify(cameraOffSelf));
    await b.waitFor(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].some((el) => el.classList.contains('no-video') && el.querySelector('.tile-name').textContent === 'Anna')`, { label: 'Ben sieht Anna ohne Bild' });
    check('Kamera aus: die anderen sehen den Anfangsbuchstaben', (await tileState(b, 'Anna'))?.noVideo === true);
    await a.click('#toggle-camera');
    const cameraBack = await b.waitFor(
        `(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'Anna'); return !tile.classList.contains('no-video') && tile.querySelector('video').videoWidth > 0; })()`,
        { label: 'Bens Sicht: Annas Bild ist zurück' },
    );
    check('Kamera wieder an: das Bild kommt zurück', Boolean(cameraBack));

    // ─── Bildschirm teilen ───
    await a.click('#toggle-screen');
    await a.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0', { label: 'Anna teilt den Bildschirm' });
    await b.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0', { label: 'Ben sieht den Bildschirm' });
    const screenHere = await screenState(a);
    const screenThere = await screenState(b);
    check('geteilter Bildschirm läuft bei der eigenen Seite', screenHere?.frames > 0 && screenHere?.videoWidth === 1280, JSON.stringify(screenHere));
    check('geteilter Bildschirm kommt bei den anderen an', screenThere?.frames > 0 && screenThere?.label === 'Anna · Bildschirm', JSON.stringify(screenThere));
    check('die Schaltfläche zeigt „Teilen beenden"', (await pressed(a, 'toggle-screen')) === 'true' && (await a.evaluate(`document.querySelector('#toggle-screen .control-label').textContent`)) === 'Teilen beenden');
    check('das Kamerabild bleibt daneben sichtbar', (await tilesOn(a)).join() === 'Anna,Ben');
    check('während geteilt wird, heißt der Hinweis „Teilen beenden"', (await a.evaluate(`document.getElementById('toggle-screen').title`)) === 'Teilen beenden · Strg + Umschalt + B');

    // ─── Vollbild des geteilten Bilds ───
    // Der Test-Browser kennt kein echtes Vollbild, browser.mjs bildet die Schnittstelle
    // nach. Geprüft ist der Ablauf (Schaltfläche, Doppelklick, Zustand, Ablehnung); das
    // Aussehen im Vollbild steht in der Stilvorlage und ist dort nachgesehen
    const fullscreenState = (page) =>
        page.evaluate(`(() => { const slot = document.querySelector('.tile-slot-screen'); const button = slot?.querySelector('.screen-fullscreen'); return button ? { offen: document.fullscreenElement === slot, gedrueckt: button.getAttribute('aria-pressed'), titel: button.title } : null; })()`);
    // Warten, bis die Zelle des geteilten Bilds (noch) da und im oder nicht im Vollbild ist
    const waitFullscreen = (page, on, label) =>
        page.waitFor(`(() => { const slot = document.querySelector('.tile-slot-screen'); return Boolean(slot) && ${on ? 'document.fullscreenElement === slot' : '!document.fullscreenElement'}; })()`, { label, timeout: 5000 });
    const shown = '{"offen":true,"gedrueckt":"true","titel":"Vollbild beenden"}';
    const hidden = '{"offen":false,"gedrueckt":"false","titel":"Vollbild"}';
    check('geteilter Bildschirm: die Schaltfläche „Vollbild" steht in seinem Bild', JSON.stringify(await fullscreenState(b)) === hidden, JSON.stringify(await fullscreenState(b)));
    await b.click('.screen-fullscreen');
    await waitFullscreen(b, true, 'Ben: Vollbild des geteilten Bilds');
    check('Vollbild: ein Klick zeigt das geteilte Bild im Vollbild, die Schaltfläche bietet das Ende an', JSON.stringify(await fullscreenState(b)) === shown, JSON.stringify(await fullscreenState(b)));
    // Das Bild selbst läuft im Vollbild weiter und behält sein Seitenverhältnis (es beginnt,
    // wie jedes geteilte Bild, mit einer kleineren Stufe: hier zählt das Verhältnis)
    const fullscreenPicture = await screenState(b);
    check(
        'Vollbild: das Bild läuft weiter und bleibt in seinem Seitenverhältnis',
        fullscreenPicture?.frames > 0 && Math.abs(fullscreenPicture.videoWidth / fullscreenPicture.videoHeight - 16 / 9) < 0.01,
        JSON.stringify(fullscreenPicture),
    );
    await b.click('.screen-fullscreen');
    await waitFullscreen(b, false, 'Ben: Vollbild beendet');
    check('Vollbild: dieselbe Schaltfläche beendet es wieder', JSON.stringify(await fullscreenState(b)) === hidden);

    await b.dblclick('.tile-screen video');
    await waitFullscreen(b, true, 'Ben: Vollbild per Doppelklick');
    check('Vollbild: ein Doppelklick aufs Bild zeigt es im Vollbild', JSON.stringify(await fullscreenState(b)) === shown);
    await b.dblclick('.tile-screen video');
    await waitFullscreen(b, false, 'Ben: Vollbild per Doppelklick beendet');
    check('Vollbild: der zweite Doppelklick beendet es', JSON.stringify(await fullscreenState(b)) === hidden);

    const fullscreenRule = await b.evaluate(`(() => {
        const rules = [...document.styleSheets].filter((sheet) => sheet.href?.startsWith(location.origin)).flatMap((sheet) => [...sheet.cssRules]);
        return rules.find((rule) => rule.selectorText === '.tile-slot-screen:fullscreen')?.style.cssText || '';
    })()`);
    check(
        'Vollbild: die Stilvorlage legt die Zelle über den ganzen Bildschirm, das Bild mittig auf Schwarz',
        /display: grid/.test(fullscreenRule) && /place-items: center/.test(fullscreenRule) && /background: (rgb\(0, 0, 0\)|#000|black)/.test(fullscreenRule),
        fullscreenRule,
    );
    await b.evaluate('window.__meetE2E.vollbildVerweigern = true');
    await b.click('.screen-fullscreen');
    await b.waitFor(`document.getElementById('banner').textContent === 'Vollbild ist hier nicht möglich.'`, { label: 'Hinweis: Vollbild nicht möglich' });
    check('Vollbild: verweigert es der Browser, sagt ein Hinweis Bescheid, statt dass nichts geschieht', JSON.stringify(await fullscreenState(b)) === hidden);
    await b.waitFor('document.getElementById("banner").hidden', { label: 'der Hinweis verschwindet von selbst', timeout: 9000 });
    check('der Hinweis verschwindet nach ein paar Sekunden von selbst', true);
    await b.evaluate('window.__meetE2E.vollbildVerweigern = false');

    // ─── Ton des geteilten Bildschirms ───
    // Die Seite fordert den Ton mit an. Die Kunstgeräte liefern dann eine (stumme) Tonspur
    const sourcesOf = async (name) => {
        const participant = (await env.participants(meeting.code)).find((person) => person.name === name);
        return (participant?.toJson().tracks ?? []).map((track) => track.source).sort();
    };
    // Ton-Elemente in der Kachel einer Person, und wie viele davon laufen
    const audioInTile = (page, name) =>
        page.evaluate(`(() => {
            const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name')?.textContent === ${JSON.stringify(name)});
            const audios = [...(tile?.querySelectorAll('.tile-audio') ?? [])];
            return { anzahl: audios.length, laufend: audios.filter((el) => !el.paused && el.srcObject?.getAudioTracks().every((track) => track.readyState === 'live')).length };
        })()`);
    await b.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name')?.textContent === 'Anna'); return tile && tile.querySelectorAll('.tile-audio').length >= 2; })()`, { label: 'Ben: Ton des Bildschirms kommt an' });
    const annaSources = await sourcesOf('Anna');
    check('Bildschirm teilen: der Ton des Bildschirms wird als eigene Spur mitgesendet', annaSources.includes('SCREEN_SHARE_AUDIO'), annaSources.join(','));
    const heard = await audioInTile(b, 'Anna');
    check('Bildschirm teilen: die anderen bekommen den Ton des Bildschirms und geben ihn wieder', heard.anzahl >= 2 && heard.laufend === heard.anzahl, JSON.stringify(heard));

    await a.click('#toggle-screen');
    await a.waitFor('!document.querySelector("#tiles .tile-screen")', { label: 'Bildschirm nicht mehr geteilt (Anna)' });
    await b.waitFor('!document.querySelector("#tiles .tile-screen")', { label: 'Bildschirm nicht mehr geteilt (Ben)' });
    check('Teilen per Schaltfläche beenden: das Bild verschwindet bei allen', (await pressed(a, 'toggle-screen')) === 'false');

    await b.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name')?.textContent === 'Anna'); return tile && tile.querySelectorAll('.tile-audio').length === 1; })()`, { label: 'Ben: Ton des Bildschirms ist weg' });
    // Der Server braucht einen Augenblick, bis eine beendete Spur aus seiner Liste verschwindet
    let audioGone = false;
    for (let attempt = 0; attempt < 30 && !audioGone; attempt += 1) {
        audioGone = !(await sourcesOf('Anna')).includes('SCREEN_SHARE_AUDIO');
        if (!audioGone) await sleep(200);
    }
    check('Teilen per Schaltfläche beenden: der Ton des Bildschirms endet mit', audioGone);

    // Ein Browser oder Nutzer, der keinen Bildschirm-Ton mitliefert: das Bild kommt trotzdem
    await a.evaluate(`window.__meetE2E.bildschirmTon = false`);
    await a.click('#toggle-screen');
    await a.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0');
    await b.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0', { label: 'Ben sieht den Bildschirm ohne Ton' });
    const still = await screenState(b);
    const silent = await sourcesOf('Anna');
    // Direkt nach dem Start beginnt das Bild mit einer kleineren Stufe: hier zählt nur, dass es läuft
    check('Bildschirm teilen ohne Ton: das Bild kommt trotzdem an, ohne eigene Tonspur', still?.videoWidth > 0 && still.frames > 0 && !silent.includes('SCREEN_SHARE_AUDIO'), JSON.stringify(still) + ' ' + silent.join(','));
    // Die Leiste des Browsers beendet die Freigabe: das Unternehmen meldet das Ende der Spur
    await a.evaluate(`window.__meetE2E.anzeige.dispatchEvent(new Event('ended'))`);
    await a.waitFor('!document.querySelector("#tiles .tile-screen")', { label: 'Freigabe über die Browser-Leiste beendet (Anna)' });
    await b.waitFor('!document.querySelector("#tiles .tile-screen")', { label: 'Freigabe über die Browser-Leiste beendet (Ben)' });
    check('Freigabe über die Leiste des Browsers beendet: Bild weg, Schaltfläche zurück', (await pressed(a, 'toggle-screen')) === 'false');

    // ─── Chat ───
    await b.click('#toggle-chat');
    await b.waitFor('!document.getElementById("chat").hidden');
    await b.type('#chat-input', 'Hallo aus Berlin!');
    await b.press('Enter');
    await b.waitFor(`document.querySelector('#chat-messages .chat-message.own p')?.textContent === 'Hallo aus Berlin!'`, { label: 'Ben sieht die eigene Nachricht' });
    check('der Chat zeigt die eigene Nachricht', true);
    check('bei geschlossenem Chat zählt das Fähnchen die ungelesene Nachricht', (await a.evaluate(`!document.getElementById('chat-badge').hidden && document.getElementById('chat-badge').textContent`)) === '1');
    check('für Vorlesegeräte steht die Nachricht bereit', /Neue Nachricht von Ben: Hallo aus Berlin!/.test(await a.evaluate(`document.getElementById('chat-hinweis').textContent`)));

    await a.click('#toggle-chat');
    await a.waitFor(`document.querySelector('#chat-messages .chat-message:not(.own) p')?.textContent === 'Hallo aus Berlin!'`, { label: 'Anna liest die Nachricht' });
    check('der Chat der anderen Seite zeigt Absender, Datum, Uhrzeit und Text', /^Ben · \S+, \d{2}\.\d{2}\., \d{2}:\d{2} Uhr$/.test(await a.evaluate(`document.querySelector('#chat-messages .chat-message:not(.own) .chat-sender').textContent`)));
    check('das Fähnchen verschwindet beim Öffnen des Chats', (await a.evaluate(`document.getElementById('chat-badge').hidden`)) === true);
    check('das Schließen-Kreuz des Chats ist groß genug für einen Finger (44 px)', await a.evaluate(`(() => { const r = document.getElementById('chat-close').getBoundingClientRect(); return r.width >= 44 && r.height >= 44; })()`));
    check('Bedienleiste und Chat-Feld tragen Namen für Vorlesegeräte', await a.evaluate(`document.querySelector('.controls').getAttribute('aria-label') === 'Bedienung' && document.getElementById('chat-input').getAttribute('aria-label') === 'Nachricht'`));

    // Ein Programmierter Wert umgeht die Längengrenze des Felds, wie es etwa ein
    // ausgefülltes Formular tut: dann muss die Seite selbst kürzen
    await a.evaluate(`(() => { document.getElementById('chat-input').value = ${JSON.stringify('x'.repeat(520))}; document.getElementById('chat-form').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('#chat-messages .chat-message:not(.own) p')?.textContent.length === 500`, { label: 'lange Nachricht gekürzt angekommen' });
    check('zu lange Nachrichten kommen gekürzt auf 500 Zeichen an', (await a.evaluate(`[...document.querySelectorAll('#chat-messages .chat-message.own p')].at(-1).textContent.length`)) === 500);

    await a.click('#chat-close');
    check('der Chat lässt sich schließen', (await a.evaluate(`document.getElementById('chat').hidden`)) === true);

    // ─── Tastaturkürzel ───
    const ownCameraOff = () => a.evaluate(`document.querySelector('#tiles .tile.local').classList.contains('no-video')`);
    await a.press('Control+d');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'false'`, { label: 'Strg + D: Mikrofon aus' });
    await b.waitFor(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].some((el) => el.classList.contains('muted') && el.querySelector('.tile-name').textContent === 'Anna')`, { label: 'Ben: Anna ist stumm' });
    check('Strg + D schaltet das Mikrofon aus', true);
    await a.press('Control+d');
    await a.waitFor(`document.getElementById('toggle-mic').getAttribute('aria-pressed') === 'true'`, { label: 'Strg + D: Mikrofon an' });

    await a.press('Control+e');
    await a.waitFor(`document.querySelector('#tiles .tile.local').classList.contains('no-video')`, { label: 'Strg + E: Kamera aus' });
    await a.press('Control+e');
    await b.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'Anna'); return !tile.classList.contains('no-video') && tile.querySelector('video').videoWidth > 0; })()`, { label: 'Strg + E: Kamera wieder an' });
    await a.waitFor(`(() => { const tile = document.querySelector('#tiles .tile.local'); return !tile.classList.contains('no-video') && tile.querySelector('video').videoWidth > 0; })()`, { label: 'Strg + E: das eigene Bild ist zurück' });
    check('Strg + E schaltet die Kamera aus und wieder ein', (await ownCameraOff()) === false);

    await a.press('Control+Shift+c');
    await a.waitFor('!document.getElementById("chat").hidden', { label: 'Strg + Umschalt + C: Chat offen' });
    check('Strg + Umschalt + C öffnet den Chat, das Feld hat den Fokus', await a.evaluate(`document.activeElement === document.getElementById('chat-input')`));
    // Im Chat-Feld gehören die Buchstaben dem Text: Strg + D schaltet dort nichts
    await a.press('Control+d');
    await sleep(600);
    check('im Chat-Feld löst Strg + D nichts aus', (await pressed(a, 'toggle-mic')) === 'true' && (await b.evaluate(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].some((el) => !el.classList.contains('muted') && el.querySelector('.tile-name').textContent === 'Anna')`)));
    await a.press('Control+Shift+c');
    await a.waitFor('document.getElementById("chat").hidden', { label: 'Strg + Umschalt + C: Chat zu' });
    check('Strg + Umschalt + C schließt den Chat, auch aus seinem Feld', true);

    await a.press('Control+Shift+b');
    await a.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0', { label: 'Strg + Umschalt + B: geteilt' });
    check('Strg + Umschalt + B teilt den Bildschirm', (await pressed(a, 'toggle-screen')) === 'true');
    await b.waitFor('document.querySelector("#tiles .tile-screen video")?.videoWidth > 0', { label: 'Ben sieht den per Kürzel geteilten Bildschirm' });
    // Bens Chat ist noch offen, sein Feld hätte den Fokus: Dort gelten keine Kürzel
    await b.click('#chat-close');
    await b.waitFor('document.getElementById("chat").hidden', { label: 'Ben: Chat zu' });
    await b.press('Control+Shift+f');
    await waitFullscreen(b, true, 'Ben: Vollbild per Kürzel');
    check('Strg + Umschalt + F zeigt den geteilten Bildschirm im Vollbild', JSON.stringify(await fullscreenState(b)) === shown, JSON.stringify(await fullscreenState(b)));
    await b.press('Control+Shift+f');
    await waitFullscreen(b, false, 'Ben: Vollbild per Kürzel beendet');
    check('Strg + Umschalt + F beendet das Vollbild wieder', true);
    await a.press('Control+Shift+b');
    await a.waitFor('!document.querySelector("#tiles .tile-screen")', { label: 'Strg + Umschalt + B: Teilen beendet' });
    check('Strg + Umschalt + B beendet das Teilen', (await pressed(a, 'toggle-screen')) === 'false');

    await a.press('?');
    await a.waitFor('document.getElementById("keys-dialog").open', { label: '?: Übersicht offen' });
    const keys = await a.evaluate(`({ zeilen: document.querySelectorAll('#keys-list > div').length, tasten: [...document.querySelectorAll('#keys-list kbd')].map((el) => el.textContent), saetze: [...document.querySelectorAll('#keys-list dt')].map((el) => el.textContent) })`);
    check('? öffnet die Übersicht: jede Sache mit ihren Tasten', keys.zeilen === 7 && keys.tasten.join() === '?,Strg,D,Strg,E,Strg,Umschalt,B,Strg,Umschalt,C,Strg,Umschalt,F,Strg,Umschalt,V' && keys.saetze.every((text) => text.length > 5), JSON.stringify(keys));
    await a.press('Escape');
    await a.waitFor('!document.getElementById("keys-dialog").open', { label: 'Esc: Übersicht zu' });
    check('Esc schließt die Übersicht', true);

    // Ein offenes Fenster hat den Vorrang: Dort schaltet Strg + D nichts
    await a.click('#toggle-settings');
    await a.waitFor('document.getElementById("settings-dialog").open', { label: 'Gerätefenster offen' });
    await a.press('Control+d');
    await sleep(600);
    check('ist ein Fenster offen, löst Strg + D nichts aus', (await pressed(a, 'toggle-mic')) === 'true');
    await a.press('Escape');
    await a.waitFor('!document.getElementById("settings-dialog").open', { label: 'Esc: Gerätefenster zu' });

    // ─── Verlassen und zurück ───
    // Erst die Rückfrage: Niemand soll durch ein Versehen aus dem Meeting fliegen
    await b.click('#leave');
    await b.waitFor('document.getElementById("leave-dialog").open', { label: 'Ben: Rückfrage vor dem Verlassen' });
    check(
        'Verlassen fragt nach: „Bleiben" hat den Fokus, das Meeting läuft noch',
        await b.evaluate(`(() => { const dialog = document.getElementById('leave-dialog'); return dialog.open && document.activeElement === document.getElementById('leave-stay') && document.getElementById('leave-stay').textContent === 'Bleiben' && !document.getElementById('room-view').hidden; })()`),
    );
    await b.click('#leave-stay');
    check('„Bleiben" schließt die Rückfrage, Ben ist noch im Meeting', (await b.evaluate('document.getElementById("leave-dialog").open')) === false && (await inMeetingOn(env, meeting.code)) === 'Anna,Ben');
    await b.press('Control+Shift+v');
    await b.waitFor('document.getElementById("leave-dialog").open', { label: 'Ben: Rückfrage per Kürzel' });
    await b.press('Escape');
    await b.waitFor('!document.getElementById("leave-dialog").open', { label: 'Esc: Rückfrage zu' });
    check('Strg + Umschalt + V öffnet die Rückfrage, Esc wirkt wie „Bleiben"', (await inMeetingOn(env, meeting.code)) === 'Anna,Ben');

    const beforeLeave = await allTracksEnded(b);
    await b.click('#leave');
    await b.waitFor('document.getElementById("leave-dialog").open');
    await b.click('#leave-confirm');
    await b.waitFor('!document.getElementById("join-view").hidden', { label: 'Ben: zurück auf der Einstiegsseite' });
    await a.waitFor(`document.querySelectorAll('#tiles .tile').length === 1`, { label: 'Anna sieht nur noch sich' });
    check('verlassen: die anderen sehen einen weniger', (await a.evaluate(`/1 \\/ 5/.test(document.getElementById('room-people').textContent)`)));
    check('verlassen: bei der Person, die bleibt, steht der Hinweis für Allein wieder', await a.evaluate(`!document.getElementById('alone-hint').hidden`));
    // Scheitert das Kopieren (etwa ohne Erlaubnis des Browsers), steht der Link zum Abschreiben da
    await a.evaluate('window.__meetE2E.kopieVerweigern = true');
    await a.click('#alone-copy');
    await a.waitFor(`!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes(${JSON.stringify(link)})`, { label: 'Hinweis mit dem Link' });
    check('allein im Raum: scheitert das Kopieren, steht der Link zum Abschreiben da', await a.evaluate(`document.getElementById('alone-copy').textContent.includes('Link kopieren')`));
    await a.evaluate('window.__meetE2E.kopieVerweigern = false');
    await sleep(800);
    const afterLeave = await allTracksEnded(b);
    check('verlassen: Kamera, Mikrofon und Bildschirm sind freigegeben', afterLeave.count >= beforeLeave.count && afterLeave.live === 0, JSON.stringify({ beforeLeave, afterLeave }));
    check('verlassen: der Name bleibt im Feld stehen', (await b.evaluate(`document.getElementById('name-input').value`)) === 'Ben');
    check('verlassen: der Meeting-Server führt nur noch Anna', (await env.participants(meeting.code)).map((participant) => participant.name).join() === 'Anna');

    await b.type('#code-input', meeting.code);
    await b.click('#join-button');
    await inRoom(b);
    await b.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`);
    await a.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`, { label: 'Ben ist zurück' });
    const chatOn = (page) => page.evaluate(`[...document.querySelectorAll('#chat-messages .chat-message')].map((el) => (el.classList.contains('own') ? 'eigene ' : '') + el.querySelector('.chat-sender').textContent.split(' · ')[0] + ': ' + el.querySelector('p').textContent.slice(0, 20)).join(' | ')`);
    const chatOfBen = `eigene Ben: Hallo aus Berlin! | Anna: ${'x'.repeat(20)}`;
    await b.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length >= 2`, { label: 'Ben: der Chatverlauf ist wieder da' }).catch(() => {});
    check('erneutes Beitreten: der Chatverlauf ist wieder da, die eigene Nachricht als eigene', (await chatOn(b)) === chatOfBen, await chatOn(b));
    check('erneutes Beitreten: der Verlauf zählt nicht als ungelesen', await b.evaluate(`document.getElementById('chat-badge').hidden`));
    check('erneutes Beitreten funktioniert', (await tilesOn(a)).join() === 'Anna,Ben');
    // Bens Bild ist wieder bei Anna angekommen, ehe seine Seite neu geladen wird. Lädt
    // jemand Hundertstelsekunden nach dem Beitritt neu, verwirft die Bibliothek bei den
    // anderen eine Spur, die noch unterwegs war (siehe HARMLESS in helfer.mjs)
    await a.waitFor(`(() => { const tile = [...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name').textContent === 'Ben'); return tile && !tile.classList.contains('no-video') && tile.querySelector('video').videoWidth > 0; })()`, { label: 'Anna empfängt Bens Bild nach seinem Wiedereintritt' });

    // ─── Seite neu laden ───
    // F5 mitten im Meeting gilt wie Verlassen: Die Einstiegsseite kommt wieder, und die
    // alte Sitzung darf auf dem Server keinen Platz mehr belegen
    const inMeeting = async () =>
        (await env.participants(meeting.code))
            .map((participant) => participant.name)
            .sort()
            .join();
    await b.goto(`${env.baseUrl}/${meeting.code}`);
    await b.waitFor(`document.readyState === 'complete' && !!document.getElementById('join-form')`, { label: 'Ben: Seite neu geladen' });
    check(
        'Seite neu geladen: die Einstiegsseite ist wieder da, Name und Zahl stehen bereit',
        await b.evaluate(`!document.getElementById('join-view').hidden && document.getElementById('room-view').hidden && document.getElementById('name-input').value === 'Ben' && document.getElementById('code-input').value === '${meeting.code}'`),
    );
    let oldSessionGone = false;
    for (const wait of [0, 500, 1000, 2000, 3000]) {
        await sleep(wait);
        oldSessionGone = (await inMeeting()) === 'Anna';
        if (oldSessionGone) break;
    }
    check('Seite neu geladen: der Server führt die alte Sitzung nicht mehr', oldSessionGone, await inMeeting());
    await b.click('#join-button');
    await inRoom(b);
    check('nach dem Neuladen klappt der Beitritt mit einem Klick', (await inMeeting()) === 'Anna,Ben', await inMeeting());
    await b.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length >= 2`, { label: 'Ben: der Chatverlauf nach dem Neuladen' }).catch(() => {});
    check('nach dem Neuladen ist der Chatverlauf wieder da', (await chatOn(b)) === chatOfBen, await chatOn(b));

    // Der Verlauf geht von Hand zu Hand: Anna geht, Ben hält ihn, Anna bekommt ihn zurück
    await t.close(anna);
    const back = await t.enter('Anna', meeting.code);
    await back.page.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length >= 2`, { label: 'Anna: der Chatverlauf in neuem Browser' }).catch(() => {});
    check('wer den Verlauf selbst nur bekommen hat, gibt ihn weiter', (await chatOn(back.page)) === `Ben: Hallo aus Berlin! | Anna: ${'x'.repeat(20)}`, await chatOn(back.page));

    await t.close(ben);
    await t.close(back);
    const later = await t.enter('Ben', meeting.code);
    await later.page.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length >= 2`, { label: 'Ben: der Chat, nachdem alle draußen waren' }).catch(() => {});
    check('waren alle draußen, ist der Chat trotzdem noch da', (await chatOn(later.page)) === `Ben: Hallo aus Berlin! | Anna: ${'x'.repeat(20)}`, await chatOn(later.page));

    // Allein im Meeting schreiben, verlassen, wieder beitreten
    await later.page.click('#toggle-chat');
    await later.page.type('#chat-input', 'nur ich');
    await later.page.evaluate(`document.getElementById('chat-form').requestSubmit()`);
    await later.page.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length === 3`);
    await sleep(300);
    await t.leave(later.page);
    await later.page.click('#join-button');
    await inRoom(later.page);
    await later.page.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length === 3`, { label: 'Ben: allein geschrieben, nach dem Wiederkommen noch da' }).catch(() => {});
    check('allein geschrieben, verlassen, wieder beigetreten: die eigene Nachricht ist noch da', (await chatOn(later.page)).endsWith('| eigene Ben: nur ich'), await chatOn(later.page));
    await t.close(later);

    // ─── Vorabchat permanenter Meetings ───
    // Auf der Einstiegsseite hinterlassen, auf der Einstiegsseite gelesen, im Meeting dabei
    await t.closeAll();
    const open = await env.createMeeting({ permanent: true });
    const url = `${env.baseUrl}/${open.code}`;
    const preChat = (page) => page.evaluate(`[...document.querySelectorAll('#pre-chat-messages .chat-message')].map((el) => (el.classList.contains('own') ? 'eigene ' : '') + el.querySelector('.chat-sender').textContent.split(' · ')[0] + ': ' + el.querySelector('p').textContent).join(' | ')`);
    const leaveNote = async (page, text) => {
        await page.type('#pre-chat-input', text);
        await page.click('#pre-chat-send');
        await page.waitFor(`document.getElementById('pre-chat-input').value === '' && !document.getElementById('pre-chat-send').disabled`, { label: `Vorabchat: „${text}" gesendet` });
    };

    const dora = (await t.open('Dora', { url, width: 1280, height: 800 })).page;
    await dora.waitFor(`!document.getElementById('pre-chat').hidden`, { label: 'der Vorabchat erscheint' });
    await dora.type('#pre-chat-input', 'ohne Namen');
    await dora.click('#pre-chat-send');
    await dora.waitFor(`!document.getElementById('pre-chat-message').hidden`, { label: 'Hinweis auf den fehlenden Namen' });
    check('Vorabchat: ohne Namen kommt ein Hinweis', /Namen/.test(await dora.evaluate(`document.getElementById('pre-chat-message').textContent`)));
    await dora.type('#name-input', 'Dora');
    await leaveNote(dora, 'Wann hast du Zeit?');
    check('Vorabchat: die Nachricht steht als eigene da, ohne dass ein Meeting läuft', (await preChat(dora)) === 'eigene Dora: Wann hast du Zeit?', await preChat(dora));
    const place = await dora.evaluate(`(() => { const a = document.getElementById('join-form').getBoundingClientRect(); const b = document.getElementById('pre-chat').getBoundingClientRect(); return { daneben: b.left >= a.right, gleichHoch: Math.abs(a.height - b.height) < 2 && Math.abs(a.top - b.top) < 2 }; })()`);
    check('Vorabchat: am Computer steht er neben der Karte, gleich hoch', place.daneben && place.gleichHoch, JSON.stringify(place));

    const emil = (await t.open('Emil', { url, phone: true })).page;
    await emil.waitFor(`document.querySelectorAll('#pre-chat-messages .chat-message').length === 1`, { label: 'Emil liest die Nachricht vorab' });
    check('Vorabchat: wer den Link öffnet, liest die Nachricht', (await preChat(emil)) === 'Dora: Wann hast du Zeit?', await preChat(emil));
    check('Vorabchat: am Handy steht er unter der Karte und passt in die Breite', await emil.evaluate(`document.getElementById('pre-chat').getBoundingClientRect().top >= document.getElementById('join-form').getBoundingClientRect().bottom && document.documentElement.scrollWidth <= innerWidth`));

    const inChat = (page, count) => page.waitFor(`document.querySelectorAll('#chat-messages .chat-message').length === ${count}`, { label: `${page.name}: ${count} Nachrichten im Meeting` });
    const texts = (page) => page.evaluate(`[...document.querySelectorAll('#chat-messages .chat-message')].map((el) => (el.classList.contains('own') ? 'eigene ' : '') + el.querySelector('p').textContent).join(' | ')`);
    await dora.click('#join-button');
    await inRoom(dora);
    await inChat(dora, 1);
    check('Vorabchat: im Meeting ist die Nachricht im Chat', (await texts(dora)) === 'eigene Wann hast du Zeit?', await texts(dora));

    // Emil schreibt draußen, Dora sieht es drinnen sofort
    await emil.type('#name-input', 'Emil');
    await leaveNote(emil, 'Jetzt gleich!');
    await inChat(dora, 2);
    check('Vorabchat: von draußen Geschriebenes kommt sofort im Meeting an und zählt als neu', (await texts(dora)) === 'eigene Wann hast du Zeit? | Jetzt gleich!' && (await dora.evaluate(`document.getElementById('chat-badge').textContent`)) === '1', await texts(dora));

    await dora.click('#toggle-chat');
    await dora.type('#chat-input', 'Komm rein');
    await dora.evaluate(`document.getElementById('chat-form').requestSubmit()`);
    await inChat(dora, 3);
    await sleep(500);
    check('im permanenten Meeting steht die eigene Nachricht nur einmal da', (await texts(dora)).split('Komm rein').length === 2, await texts(dora));

    // Das x an eigenen Nachrichten: weg bei allen, drinnen wie draußen
    const removable = (page, list) => page.evaluate(`[...document.querySelectorAll('${list} .chat-message')].filter((el) => el.querySelector('.chat-remove')).map((el) => el.querySelector('p').textContent).join(' | ')`);
    check('ein x haben nur die eigenen Nachrichten', (await removable(dora, '#chat-messages')) === 'Wann hast du Zeit? | Komm rein', await removable(dora, '#chat-messages'));
    // Dieselbe Person schreibt in einem zweiten Fenster vorab: Im Raum kommt es vom Server
    await dora.evaluate(`fetch('/api/meetings/' + document.getElementById('code-input').value + '/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: localStorage.getItem('meet:chat-kennzeichen') + '-zweites', name: 'Dora', text: 'Zweites Fenster', key: localStorage.getItem('meet:chat-schluessel') }) }).then((response) => response.status)`);
    await inChat(dora, 4);
    check('eine eigene Nachricht aus einem anderen Fenster steht als eigene da, mit x', (await texts(dora)).endsWith('eigene Zweites Fenster') && (await removable(dora, '#chat-messages')).endsWith('Zweites Fenster'), await texts(dora));
    await dora.click('#chat-messages .chat-message:last-child .chat-remove');
    await inChat(dora, 3);
    await dora.type('#chat-input', 'Vertipt');
    await dora.evaluate(`document.getElementById('chat-form').requestSubmit()`);
    await inChat(dora, 4);
    await dora.click('#chat-messages .chat-message:last-child .chat-remove');
    await inChat(dora, 3);
    check('das x entfernt die eigene Nachricht im Meeting', !(await texts(dora)).includes('Vertipt'), await texts(dora));
    await leaveNote(emil, 'Falsch');
    await inChat(dora, 4);
    await emil.click('#pre-chat-messages .chat-message:last-child .chat-remove');
    await inChat(dora, 3);
    check('im Vorabchat Entferntes verschwindet auch im Meeting', !(await texts(dora)).includes('Falsch') && !(await preChat(emil)).includes('Falsch') && !(await preChat(emil)).includes('Vertipt'), await preChat(emil));

    await t.leave(dora);
    await dora.waitFor(`document.querySelectorAll('#pre-chat-messages .chat-message').length === 3`, { label: 'nach dem Verlassen ist der Chat wieder auf der Einstiegsseite' });
    check('permanentes Meeting: der Chat bleibt, auch wenn alle gegangen sind', (await preChat(dora)) === 'eigene Dora: Wann hast du Zeit? | Emil: Jetzt gleich! | eigene Dora: Komm rein', await preChat(dora));
    check('auf der Einstiegsseite haben alle eigenen Nachrichten ein x', (await removable(dora, '#pre-chat-messages')) === 'Wann hast du Zeit? | Komm rein', await removable(dora, '#pre-chat-messages'));
}

// Der Meeting-Raum mit zwei Personen: Bild und Ton in beide Richtungen, Schaltflächen,
// Bildschirm teilen, Chat, Verlassen und erneutes Betreten.

import { allTracksEnded, controlState, inRoom, screenState, sleep, tileState } from './helfer.mjs';

export const title = 'Meeting-Raum';

const pressed = (page, id) => page.evaluate(`document.getElementById('${id}').getAttribute('aria-pressed')`);
const tilesOn = (page) => page.evaluate(`[...document.querySelectorAll('#tiles .tile:not(.tile-screen) .tile-name')].map((el) => el.textContent).sort()`);

export async function run({ env, t, check }) {
    const meeting = await env.createMeeting({ title: 'Teambesprechung', minutes: 30 });
    const anna = await t.enter('Anna', meeting.code);
    const ben = await t.enter('Ben', meeting.code);
    const { page: a } = anna;
    const { page: b } = ben;

    check('die Kopfzeile nennt die Meeting-Zahl', (await a.evaluate(`document.getElementById('room-code').textContent`)) === meeting.code);
    const header = (page, id) => page.evaluate(`document.getElementById('${id}').textContent`);
    check('die Kopfzeile nennt die Restzeit mit Ende', /Uhr · noch 30 min/.test(await header(a, 'room-time')), await header(a, 'room-time'));

    await a.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`, { label: 'Anna sieht zwei Kacheln' });
    await b.waitFor(`document.querySelectorAll('#tiles .tile').length === 2`, { label: 'Ben sieht zwei Kacheln' });
    check('die Kopfzeile zählt die Personen', /2 \/ 5/.test(await header(a, 'room-people')) && /2 \/ 5/.test(await header(b, 'room-people')), `${await header(a, 'room-people')} / ${await header(b, 'room-people')}`);
    check('beide sehen beide mit Namen', (await tilesOn(a)).join() === 'Anna,Ben' && (await tilesOn(b)).join() === 'Anna,Ben', `${(await tilesOn(a)).join()} / ${(await tilesOn(b)).join()}`);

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
        Object.values(purposes).length >= 6 && Object.values(purposes).every(Boolean) && purposes['toggle-screen'] === 'Bildschirm teilen' && purposes.leave === 'Meeting verlassen',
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
    check('der Hinweis der Schaltfläche folgt ihrem Zustand: „Mikrofon aus" / „Mikrofon"', titleOff === 'Mikrofon aus' && titleOn === 'Mikrofon', `${titleOff} / ${titleOn}`);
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
    check('während geteilt wird, heißt der Hinweis „Teilen beenden"', (await a.evaluate(`document.getElementById('toggle-screen').title`)) === 'Teilen beenden');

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
    check('der Chat der anderen Seite zeigt Absender und Text', (await a.evaluate(`document.querySelector('#chat-messages .chat-message:not(.own) .chat-sender').textContent`)) === 'Ben');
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

    // ─── Verlassen und zurück ───
    const beforeLeave = await allTracksEnded(b);
    await t.leave(b);
    await a.waitFor(`document.querySelectorAll('#tiles .tile').length === 1`, { label: 'Anna sieht nur noch sich' });
    check('verlassen: die anderen sehen einen weniger', (await a.evaluate(`/1 \\/ 5/.test(document.getElementById('room-people').textContent)`)));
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
    check('erneutes Beitreten funktioniert', (await tilesOn(a)).join() === 'Anna,Ben');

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

    await t.close(ben);
    await t.close(anna);
}

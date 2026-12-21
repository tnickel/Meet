// Verbindung: die Anzeige in der Kopfzeile, was bei einem Abriss passiert (Ausfall des
// Meeting-Servers, eine vom Server getrennte Person), das Ende durch die Verwaltung und
// durch die Zeit, ein volles Meeting und ein abgebrochener Verbindungsaufbau.

import { clickOverlayAction, connectionState, inRoom, overlayTitle, sleep, tileState } from './helfer.mjs';

export const title = 'Verbindung';

// Farbe und Zahl der leuchtenden Balken der Anzeige
const appearance = (page) =>
    page.evaluate(`(() => {
        const element = document.getElementById('room-connection');
        return {
            bars: [...element.querySelectorAll('.signal-bar')].filter((bar) => getComputedStyle(bar).opacity === '1').length,
            colour: getComputedStyle(element).color,
            valueColour: getComputedStyle(document.getElementById('room-connection-value')).color,
        };
    })()`);

const namesIn = async (env, code) =>
    (await env.participants(code))
        .map((participant) => participant.name)
        .sort()
        .join();

// Schaltet die Störquelle für die Leitung von Ton und Bild ein (rttMs null: aus)
const setFault = (page, rttMs, lossPercent = 0) =>
    page.evaluate(`window.__meetE2E.netz = ${rttMs === null ? 'null' : `{ antwortzeit: ${rttMs}, verlust: ${lossPercent} }`}`);

// Wartet, bis die Anzeige diese Stufe zeigt und Antwortzeit und Paketverlust in den
// Spannen liegen. Die Werte sind geglättet, sie brauchen ein paar Messungen
const reaches = (page, { level, rtt = [0, 150], loss = [0, 1] }, label) =>
    page
        .waitFor(
            `(() => {
                const element = document.getElementById('room-connection');
                const rtt = Number(element.dataset.rtt);
                const loss = Number(element.dataset.loss || 0);
                return element.dataset.level === '${level}' && rtt >= ${rtt[0]} && rtt <= ${rtt[1]} && loss >= ${loss[0]} && loss <= ${loss[1]};
            })()`,
            { label, timeout: 45_000 },
        )
        .then(
            () => true,
            (error) => error.message,
        );

const pressedIs = (page, id, value) => page.waitFor(`document.getElementById('${id}').getAttribute('aria-pressed') === '${value}'`, { label: `${id} ist ${value ? 'ein' : 'aus'}` });

// Der Zeitpunkt, zu dem eine Prüfung den Ausfall des Servers herbeiführt: ab dann sind
// seine Spuren in den Meldungen des Tabs erwartet.
// - Die Bibliothek fragt vor jedem Wiederverbindungsversuch /rtc/v1/validate ab. Solange
//   der Server weg ist, lehnt der Browser die Verbindung ab und die Bibliothek meldet
//   „Failed to fetch"; nach einem Neustart antwortet er 404 „requested room does not
//   exist", weil der Raum nicht mehr da ist.
// - Den Fehler des Websockets meldet der Browser selbst.
// - Der automatische Wiederbeitritt fragt beim Backend an; solange der Server weg ist,
//   antwortet es 503.
const OUTAGE_ERRORS = [
    /^Failed to fetch/,
    /^requested room does not exist/,
    /Failed to load resource: net::ERR_CONNECTION_REFUSED .*\/rtc\/v1\//,
    /status of 404 \(Not Found\) .*\/rtc\/v1\/validate/,
    /status of 503 \(Service Unavailable\) .*\/api\/join/,
    /WebSocket connection to 'ws:\/\/[^']*\/rtc\/v1/,
];
const expectOutage = (page) => {
    for (const pattern of OUTAGE_ERRORS) page.ignoreErrors(pattern);
};

// Verlässt den laufenden Raum und betritt einen anderen über die Einstiegsseite
async function switchRoom(t, member, code) {
    await t.leave(member.page);
    await member.page.type('#code-input', code);
    await member.page.click('#join-button');
    await inRoom(member.page);
}

export async function run({ env, t, check }) {
    // ─── Die Anzeige, gemessen an Ton und Bild ───
    // Die erste Messung nach dem Beitritt schätzt über die Webseite, weil Ton und Bild
    // noch nicht laufen. Danach wird an ihrer Leitung gemessen; die Störquelle des Tests
    // (window.__meetE2E.netz, siehe browser.mjs) verbiegt deren Statistik
    const solo = await env.createMeeting({ minutes: 30 });
    const anna = await t.enter('Anna', solo.code);
    await anna.page.waitFor(`document.getElementById('room-connection').dataset.source === 'medien'`, { label: 'Anzeige misst an Ton und Bild' });
    const media = await connectionState(anna.page);
    check(
        'Anzeige: Antwortzeit in Millisekunden, grün, an Ton und Bild gemessen',
        media.level === 'green' && media.source === 'medien' && /^\d+ ms$/.test(media.text) && Number(media.rtt) < 150,
        JSON.stringify(media),
    );
    check(
        'Anzeige: der Hinweis nennt die Werte und die Quelle',
        /^Verbindung gut\. Antwortzeit \d+ ms, Paketverlust \d+,\d %\. Gemessen an der Leitung für Ton und Bild\.$/.test(media.title),
        media.title,
    );
    const green = await appearance(anna.page);
    check('Anzeige: grün, vier Balken leuchten, Zahl in derselben Farbe', green.bars === 4 && green.colour === green.valueColour, JSON.stringify(green));

    // (künstliche Antwortzeit, künstlicher Paketverlust, Stufe, Zahl der Balken, Spanne der Antwortzeit, Spanne des Verlusts)
    const mediaSteps = [
        [220, 0, 'yellow', 3, [151, 330]],
        [450, 0, 'orange', 2, [301, 650]],
        [800, 0, 'red', 1, [601, 1000]],
        [20, 10, 'red', 1, [1, 150], [5, 15]],
    ];
    for (const [rtt, loss, level, bars, rttRange, lossRange] of mediaSteps) {
        await setFault(anna.page, rtt, loss);
        const reached = await reaches(anna.page, { level, rtt: rttRange, loss: lossRange }, `Ton und Bild: ${level} bei ${rtt} ms, ${loss} % Verlust`);
        const look = reached === true ? await appearance(anna.page) : null;
        check(
            `Anzeige an Ton und Bild: ${rtt} ms${loss ? `, ${loss} % Verlust` : ''} → ${level}`,
            reached === true && look.bars === bars,
            reached === true ? JSON.stringify(look) : reached,
        );
    }
    const byLoss = await connectionState(anna.page);
    check('Anzeige an Ton und Bild: Paketverlust allein färbt rot, der Hinweis nennt ihn', /^Verbindung schlecht.*Paketverlust \d+,\d %/.test(byLoss.title), byLoss.title);
    await setFault(anna.page, null);
    const recovered = await reaches(anna.page, { level: 'green' }, 'Anzeige wieder grün');
    check('Anzeige an Ton und Bild: nach dem Ende der Störung wieder grün', recovered === true && (await appearance(anna.page)).bars === 4, recovered);

    // ─── Die Anzeige ohne Ton und Bild: Schätzung über die Webseite ───
    // Hier hilft die Drosselung des Test-Browsers, denn sie betrifft die Anfragen der Seite
    await anna.page.click('#toggle-mic');
    await pressedIs(anna.page, 'toggle-mic', 'false');
    await anna.page.click('#toggle-camera');
    await pressedIs(anna.page, 'toggle-camera', 'false');
    await anna.page.waitFor(`document.getElementById('room-connection').dataset.source === 'webseite'`, { label: 'Anzeige schaltet auf die Schätzung über die Webseite' });
    const estimate = await connectionState(anna.page);
    check('Anzeige ohne Ton und Bild: Schätzung über die Webseite, im Hinweis erklärt', estimate.level === 'green' && /Verbindung gut\. Antwortzeit \d+ ms\. Geschätzt über die Webseite/.test(estimate.title), JSON.stringify(estimate));

    // (Drosselung, Stufe, Zahl der Balken, erlaubte Spanne der Antwortzeit)
    const steps = [
        [250, 'yellow', 3, [151, 330]],
        [500, 'orange', 2, [301, 650]],
        [900, 'red', 1, [601, 1000]],
        [0, 'green', 4, [1, 150]],
    ];
    for (const [latency, level, bars, rttRange] of steps) {
        await anna.page.setNetwork({ latency });
        const reached = await reaches(anna.page, { level, rtt: rttRange }, `Schätzung: ${level} bei ${latency} ms`);
        const look = reached === true ? await appearance(anna.page) : null;
        check(
            `Anzeige als Schätzung: ${latency} ms Verzögerung → ${level}`,
            reached === true && look.bars === bars,
            reached === true ? JSON.stringify(look) : reached,
        );
    }
    check('Anzeige als Schätzung: der Hinweis passt zur Stufe', /Verbindung gut\. Antwortzeit \d+ ms\. Geschätzt über die Webseite/.test((await connectionState(anna.page)).title));

    // Geräte wieder an: die Anzeige kehrt zur Leitung von Ton und Bild zurück
    await anna.page.click('#toggle-mic');
    await pressedIs(anna.page, 'toggle-mic', 'true');
    await anna.page.click('#toggle-camera');
    await pressedIs(anna.page, 'toggle-camera', 'true');
    await anna.page.waitFor(`document.getElementById('room-connection').dataset.source === 'medien'`, { label: 'Anzeige misst wieder an Ton und Bild' });
    check('Geräte wieder an: die Anzeige misst wieder an Ton und Bild', /^\d+ ms$/.test((await connectionState(anna.page)).text));

    // ─── Der Meeting-Server fällt aus ───
    const team = await env.createMeeting({ minutes: 30 });
    const other = await env.createMeeting({ minutes: 30 });
    await switchRoom(t, anna, team.code);
    await anna.page.waitFor(`document.getElementById('room-connection').dataset.source === 'medien'`);

    expectOutage(anna.page);
    const outageStarted = Date.now();
    await env.stopLiveKit();
    await anna.page.waitFor(`!document.getElementById('banner').hidden && /Verbindung unterbrochen/.test(document.getElementById('banner').textContent)`, {
        label: 'Anna: Hinweisband „Verbindung unterbrochen"',
        timeout: 120_000,
    });
    check('Server-Ausfall: das Hinweisband meldet die Unterbrechung', true);
    const during = await connectionState(anna.page);
    check('Server-Ausfall: die Anzeige ist rot ohne Zahl', during.level === 'red' && during.text === '–', JSON.stringify(during));

    // Die Bibliothek versucht eine Weile von selbst; erst danach fragt die Seite nach
    const gaveUp = await anna.page
        .waitFor(`!document.getElementById('overlay').hidden && document.getElementById('overlay-title').textContent === 'Verbindung getrennt'`, {
            label: 'Anna: Verbindung getrennt',
            timeout: 180_000,
        })
        .then(
            () => true,
            (error) => error.message,
        );
    console.log(`       (Der Browser probierte es ${((Date.now() - outageStarted) / 1000).toFixed(0)} s lang, bevor er aufgab)`);
    check('Server-Ausfall dauert an: das Hinweisfenster bietet „Erneut beitreten"', gaveUp === true, gaveUp === true ? '' : gaveUp);

    await env.restartLiveKit();
    // Doppelt geklickt: es darf nur ein Versuch entstehen, sonst bliebe ein stummer
    // Teilnehmer im Raum und belegte einen Platz
    await clickOverlayAction(anna.page, 'Erneut beitreten');
    await clickOverlayAction(anna.page, 'Erneut beitreten');
    await inRoom(anna.page);
    await sleep(3000);
    check('Erneut beitreten (doppelt geklickt): genau eine Anna ist im Raum', (await namesIn(env, team.code)) === 'Anna', await namesIn(env, team.code));
    const back = await connectionState(anna.page);
    check('nach dem Wiederbeitritt misst die Anzeige wieder', back.state === 'online' && back.source === 'medien' && /^\d+ ms$/.test(back.text), JSON.stringify(back));

    // ─── Der Server trennt eine Person ───
    // (wie ein Verwalter mit Zusatzwerkzeug). Der erste Abriss in Folge wird von selbst repariert
    const ben = await t.enter('Ben', team.code);
    await ben.page.waitFor(`document.getElementById('room-connection').dataset.state === 'online' && document.getElementById('room-connection').dataset.source === 'medien'`, { label: 'Ben: Anzeige misst' });
    // Erst wenn Bild und Ton der anderen ankommen, ist der Beitritt vollständig (sonst
    // fällt der Server gleich in die Lücke zwischen Verbindung und Veröffentlichen)
    await tileState(ben.page, 'Anna');

    await env.removeParticipant(team.code, 'Ben');
    await ben.page.waitFor(`!document.getElementById('overlay').hidden && document.getElementById('overlay-title').textContent === 'Verbindung wird wiederhergestellt…'`, {
        label: 'Ben: automatischer Versuch geplant',
        timeout: 20_000,
        interval: 50,
    });
    check('vom Server getrennt: die Seite plant von selbst den erneuten Beitritt', true);
    const severed = await connectionState(ben.page);
    check('vom Server getrennt: die Anzeige ist rot ohne Zahl', severed.level === 'red' && severed.text === '–', JSON.stringify(severed));
    await inRoom(ben.page);
    await ben.page.waitFor(`document.getElementById('room-connection').dataset.state === 'online'`, { label: 'Ben: wieder verbunden' });
    check('vom Server getrennt: die Person ist von selbst wieder im Raum', (await namesIn(env, team.code)) === 'Anna,Ben', await namesIn(env, team.code));

    // … und noch einmal, diesmal bricht Ben ab, während die Seite auf den automatischen
    // Versuch wartet (2 s), und betritt sofort ein anderes Meeting. Der noch laufende
    // Timer darf den neuen Raum nicht wieder abreißen (war ein Fehler)
    await env.removeParticipant(team.code, 'Ben');
    await ben.page.waitFor(`!document.getElementById('overlay').hidden && document.getElementById('overlay-title').textContent === 'Verbindung wird wiederhergestellt…'`, {
        label: 'Ben: automatischer Versuch geplant (zweiter Abriss)',
        timeout: 20_000,
        interval: 50,
    });
    const cancelled = await clickOverlayAction(ben.page, 'Abbrechen');
    await ben.page.waitFor(`!document.getElementById('join-view').hidden && document.getElementById('room-view').hidden`, { label: 'Ben: zurück auf der Einstiegsseite', timeout: 5000 });
    await ben.page.evaluate(`(() => { document.getElementById('code-input').value = ${JSON.stringify(other.code)}; document.getElementById('join-form').requestSubmit(); })()`);
    await inRoom(ben.page);
    await sleep(6000);
    const bensRoom = await ben.page.evaluate(`({ code: document.getElementById('room-code').textContent, room: !document.getElementById('room-view').hidden, title: document.getElementById('overlay').hidden ? '' : document.getElementById('overlay-title').textContent })`);
    check('Abbrechen im automatischen Versuch: Ben bleibt im anderen Meeting', cancelled === true && bensRoom.room && bensRoom.code === other.code && !bensRoom.title, JSON.stringify(bensRoom));
    check('Abbrechen im automatischen Versuch: der Server führt Ben nur im anderen Meeting', (await namesIn(env, team.code)) === 'Anna' && (await namesIn(env, other.code)) === 'Ben', `${await namesIn(env, team.code)} / ${await namesIn(env, other.code)}`);

    await t.close(anna);

    // ─── Kurzer Ausfall des Servers ───
    // Die Räume sind danach weg (der Server legt keine selbst an). Die Person muss von
    // selbst zurückfinden, ohne zu klicken, und darf danach keinen Hinweis mehr sehen
    expectOutage(ben.page);
    await env.stopLiveKit();
    await ben.page.waitFor(`!document.getElementById('banner').hidden && /Verbindung unterbrochen/.test(document.getElementById('banner').textContent)`, { label: 'Ben: Hinweisband „Verbindung unterbrochen"', timeout: 30_000 });
    await env.restartLiveKit();
    const healed = await ben.page
        .waitFor(`!document.getElementById('room-view').hidden && document.getElementById('overlay').hidden && document.getElementById('banner').hidden && document.getElementById('room-connection').dataset.state === 'online'`, {
            label: 'kurzer Ausfall überstanden',
            timeout: 120_000,
        })
        .then(
            () => true,
            (error) => error.message,
        );
    check('kurzer Ausfall des Servers: der Raum findet von selbst zurück', healed === true, healed === true ? '' : healed);
    let backOnServer = false;
    for (const wait of [0, 500, 1000, 1000, 2000]) {
        await sleep(wait);
        backOnServer = (await namesIn(env, other.code)) === 'Ben';
        if (backOnServer) break;
    }
    check('kurzer Ausfall des Servers: der Server führt die Person wieder', backOnServer, await namesIn(env, other.code));
    await sleep(4000);
    const settledView = await ben.page.evaluate(`({ banner: document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent, overlay: document.getElementById('overlay').hidden ? '' : document.getElementById('overlay-title').textContent })`);
    check('kurzer Ausfall des Servers: danach bleibt kein Hinweis stehen', settledView.banner === '' && settledView.overlay === '', JSON.stringify(settledView));
    check('kurzer Ausfall des Servers: die Anzeige misst wieder', (await connectionState(ben.page)).state === 'online' && /^\d+ ms$/.test((await connectionState(ben.page)).text));

    await t.close(ben);

    // ─── Volles Meeting ───
    const full = await env.createMeeting({ minutes: 30 });
    const crowd = [];
    for (const name of ['Anna', 'Ben', 'Cara', 'David', 'Elif']) crowd.push(await t.enter(name, full.code));
    const sixth = await t.open('Felix', { url: `${env.baseUrl}/${full.code}` });
    await sixth.page.type('#name-input', 'Felix');
    await sixth.page.click('#join-button');
    await sixth.page.waitFor(`!document.getElementById('join-message').hidden`, { label: 'Hinweis für den Sechsten' });
    const sixthMessage = await sixth.page.evaluate(`document.getElementById('join-message').textContent`);
    check('volles Meeting: die sechste Person bekommt eine Erklärung', /voll \(maximal 5 Personen\)/.test(sixthMessage), sixthMessage);
    check('volles Meeting: der Raum bleibt zu', (await sixth.page.evaluate(`document.getElementById('room-view').hidden`)) === true);
    check('volles Meeting: der Server führt genau fünf', (await env.participants(full.code)).length === 5);
    await t.close(sixth);
    for (const member of crowd) await t.close(member);

    // ─── Abbrechen während des Verbindungsaufbaus ───
    const quiet = await env.createMeeting({ minutes: 30 });
    const gina = await t.enter('Gina', quiet.code);
    const hugo = await t.open('Hugo', { url: `${env.baseUrl}/${quiet.code}` });
    // Langsames Netz: der Beitritt dauert lange genug, um ihn abzubrechen
    await hugo.page.setNetwork({ latency: 1200 });
    await hugo.page.type('#name-input', 'Hugo');
    await hugo.page.click('#join-button');
    await hugo.page.waitFor(`document.getElementById('overlay-title').textContent === 'Verbindung wird hergestellt…'`, { label: 'Hugo baut die Verbindung auf' });
    await clickOverlayAction(hugo.page, 'Abbrechen');
    await hugo.page.waitFor(`!document.getElementById('join-view').hidden && document.getElementById('room-view').hidden`, { label: 'Hugo: zurück auf der Einstiegsseite', timeout: 10_000 });
    await hugo.page.setNetwork({});
    await sleep(9000);
    check('Abbrechen beim Verbindungsaufbau: es bleibt kein stummer Teilnehmer im Raum', (await namesIn(env, quiet.code)) === 'Gina', await namesIn(env, quiet.code));
    await hugo.page.type('#code-input', quiet.code);
    await hugo.page.click('#join-button');
    await inRoom(hugo.page);
    check('nach dem Abbrechen klappt der Beitritt', (await namesIn(env, quiet.code)) === 'Gina,Hugo', await namesIn(env, quiet.code));

    // ─── Die Verwaltung beendet das Meeting ───
    await env.login();
    const ended = await env.api('POST', `/api/admin/meetings/${quiet.code}/end`);
    check('Beenden über die Schnittstelle: Antwort 200', ended.status === 200, String(ended.status));
    for (const member of [gina, hugo]) {
        await member.page.waitFor(`document.getElementById('overlay-title').textContent === 'Dieses Meeting ist beendet'`, { label: `${member.page.name}: Meeting beendet` });
    }
    check('Beenden durch die Verwaltung: alle im Raum sehen „Dieses Meeting ist beendet"', true);
    check('Beenden durch die Verwaltung: der Server führt niemanden mehr', (await env.participants(quiet.code)).length === 0);
    check('Beenden durch die Verwaltung: „Erneut beitreten" wird nicht angeboten', (await hugo.page.evaluate(`[...document.querySelectorAll('#overlay-actions button')].map((el) => el.textContent).join()`)) === 'Zur Startseite');
    await t.close(hugo);
    await t.close(gina);

    // ─── Die Zeit läuft ab ───
    const timed = await env.createShortMeeting(25);
    const ida = await t.enter('Ida', timed.code);
    await ida.page.waitFor(`document.querySelector('#room-time .time-left').textContent === 'läuft weiter'`, { label: 'Kopfzeile nach Ablauf der Zeit', timeout: 60_000 });
    for (let i = 0; i < 20 && !env.store.get(timed.code).overtime; i += 1) await sleep(500);
    await sleep(3000);
    check(
        'Zeit abgelaufen: die Person im Raum bleibt drin, das Meeting läuft weiter',
        env.store.get(timed.code).overtime === true && (await namesIn(env, timed.code)) === 'Ida' && (await ida.page.evaluate(`document.getElementById('overlay').hidden`)),
    );
    const spaet = await t.enter('Jan', timed.code);
    check('Zeit abgelaufen: solange jemand drin ist, kommt noch jemand hinein', (await namesIn(env, timed.code)) === 'Ida,Jan', await namesIn(env, timed.code));
    await t.close(spaet);
    await ida.page.evaluate(`document.getElementById('leave-confirm').click()`);
    // Eine Minute nach dem Letzten ist Schluss
    for (let i = 0; i < 100 && !env.store.get(timed.code).closedAt; i += 1) await sleep(1000);
    let closed = '';
    for (const wait of [0, 1000, 2000, 4000, 8000]) {
        await sleep(wait ? 1000 : 0);
        closed = env.store.get(timed.code)?.closedAt || '';
        if (closed) break;
    }
    check('Zeit abgelaufen: der Scheduler schließt den Raum', Boolean(closed));
    check('Zeit abgelaufen: ein neuer Beitritt wird abgelehnt', (await env.api('POST', '/api/join', { code: timed.code, name: 'Spät' })).status === 410);
    await t.close(ida);
}

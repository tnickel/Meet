// Die Anordnung am Bildschirm: nichts ragt über die Bühne, die Seite wird nicht breiter
// als das Fenster, Kopfzeile und Bedienleiste bleiben erreichbar. Gemessen mit 1 bis 5
// Personen in Fenstergrößen vom Handy bis zum großen Bildschirm, ohne und mit
// geteiltem Bildschirm.

import { sleep } from './helfer.mjs';

export const title = 'Anordnung am Bildschirm';

// [Breite, Höhe, handy]
const SIZES = [
    [360, 640, true], [390, 844, true], [640, 280, true], [667, 375, true], [844, 390, true],
    [683, 650, false], [800, 600, false], [870, 600, false], [1024, 600, false], [1280, 820, false], [1920, 1080, false],
];

const MEASURE = `(() => {
    const rect = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
    const shown = (selector) => [...document.querySelectorAll(selector)].filter((el) => !el.hidden && el.getClientRects().length > 0);
    return {
        viewport: [innerWidth, innerHeight],
        scale: visualViewport.scale,
        page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
        stage: rect(document.querySelector('.stage')),
        header: shown('.room-header > *').map(rect),
        bar: rect(document.querySelector('.controls')),
        buttons: shown('.controls .control').map(rect),
        tiles: [...document.querySelectorAll('#tiles .tile')].map(rect),
        // Das Namensschild jeder Kachel, in derselben Reihenfolge wie die Kacheln
        labels: [...document.querySelectorAll('#tiles .tile')].map((tile) => rect(tile.querySelector('.tile-label'))),
        // Die Leiste „noch allein im Raum" (null, wenn sie nicht steht) samt ihrer Schaltfläche
        alone: document.getElementById('alone-hint').hidden ? null : rect(document.getElementById('alone-hint')),
        aloneButton: document.getElementById('alone-hint').hidden ? null : rect(document.getElementById('alone-copy')),
        fullscreen: (() => { const el = document.querySelector('.screen-fullscreen'); return el && !el.hidden ? rect(el) : null; })(),
    };
})()`;

// Liegt das eine Rechteck [links, oben, Breite, Höhe] ganz im anderen? (Eine Rundungsdifferenz
// von einem Pixel ist erlaubt)
const inside = ([x, y, w, h], [ox, oy, ow, oh]) => x >= ox - 1 && y >= oy - 1 && x + w <= ox + ow + 1 && y + h <= oy + oh + 1;
// Überdecken sich zwei Rechtecke?
const overlaps = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];

// Prüft eine Messung und sammelt, was nicht passt
function problems(m, { minTile }) {
    const [width, height] = m.viewport;
    const [sx, sy, sw, sh] = m.stage;
    const issues = [];
    if (m.scale !== 1) issues.push('die Seite ist breiter als das Fenster (Maßstab ' + m.scale + ')');
    if (m.page[0] > width) issues.push('die Seite ist ' + m.page[0] + ' px breit bei ' + width + ' px Fenster');
    for (const [x, y, w, h] of m.tiles) {
        if (x < sx - 1 || y < sy - 1 || x + w > sx + sw + 1 || y + h > sy + sh + 1) issues.push(`eine Kachel ragt über die Bühne (Kachel ${[x, y, w, h]}, Bühne ${m.stage}, Fenster ${m.viewport})`);
        if (Math.min(w, h) < minTile) issues.push(`eine Kachel ist zu klein (${w}×${h})`);
        if (w === 0 || h === 0) issues.push('eine Kachel hat keine Fläche');
    }
    // Das Namensschild (Name, „Du", Mikrofon-Symbol) bleibt auch auf kleinen Kacheln in seiner
    m.labels.forEach((label, index) => {
        if (m.tiles[index] && !inside(label, m.tiles[index])) issues.push(`ein Namensschild ragt über seine Kachel (Schild ${label}, Kachel ${m.tiles[index]})`);
    });
    if (m.alone) {
        if (!inside(m.alone, [0, 0, width, height])) issues.push('die Leiste „noch allein" ragt aus dem Fenster');
        // Sie steht zwischen Bild und Bedienleiste, statt eines von beiden zu überdecken
        if (overlaps(m.alone, m.stage) || overlaps(m.alone, m.bar)) issues.push('die Leiste „noch allein" überdeckt Bild oder Bedienung');
    }
    const header = m.header.slice().sort((a, b) => a[0] - b[0]);
    header.forEach((item, index) => {
        if (item[0] < 0 || item[0] + item[2] > width) issues.push('ein Kopfzeilen-Element ragt aus dem Fenster');
        if (index && item[0] < header[index - 1][0] + header[index - 1][2]) issues.push('zwei Kopfzeilen-Elemente überdecken sich');
    });
    if (!inside(m.bar, [0, 0, width, height])) issues.push('die Bedienleiste ragt aus dem Fenster');
    const buttons = m.buttons.slice().sort((a, b) => a[0] - b[0]);
    buttons.forEach((button, index) => {
        if (button[0] < 0 || button[0] + button[2] > width) issues.push('eine Schaltfläche ragt aus dem Fenster');
        if (index && button[0] < buttons[index - 1][0] + buttons[index - 1][2]) issues.push('zwei Schaltflächen überdecken sich');
    });
    return issues;
}

export async function run({ env, t, check }) {
    const meeting = await env.createMeeting({ minutes: 30 });
    const crowd = [];
    for (const name of ['Anna', 'Ben', 'Cara', 'David', 'Elif']) crowd.push(await t.enter(name, meeting.code));
    const page = crowd[0].page;

    const measure = () => page.evaluate(MEASURE);
    const label = (w, h, phone) => `${w}×${h}${phone ? ' (Handy)' : ''}`;

    // Pro Personenzahl einmal durch alle Fenstergrößen; dann verlässt eine Person den Raum
    const failures = new Map();
    for (let count = 5; count >= 1; count -= 1) {
        await page.waitFor(`document.querySelectorAll('#tiles .tile').length === ${count}`, { label: `${count} Kacheln` });
        for (const [w, h, phone] of SIZES) {
            await page.setViewport(w, h, { phone });
            await sleep(500);
            const m = await measure();
            const failed = [];
            if (m.tiles.length !== count) failed.push(`${m.tiles.length} Kacheln statt ${count}`);
            // Die Leiste „noch allein" steht genau dann, wenn eine Person allein ist
            if (count === 1 && !m.alone) failed.push('allein im Raum fehlt der Hinweis');
            if (count > 1 && m.alone) failed.push('der Hinweis „noch allein" steht, obwohl mehrere im Raum sind');
            for (const issue of problems(m, { minTile: 40 })) failed.push(issue);
            if (failed.length) failures.set(label(w, h, phone), [...(failures.get(label(w, h, phone)) ?? []), ...failed.map((issue) => `${count} Personen: ${issue}`)]);
        }
        if (count > 1) {
            // Die letzte Person geht über die Schaltfläche und die Rückfrage; ihre Seite
            // wartet dann auf der Einstiegsseite (unten kommt sie zurück)
            const leavingMember = crowd[count - 1];
            await leavingMember.page.evaluate(`document.getElementById('leave').click()`);
            await leavingMember.page.waitFor(`document.getElementById('leave-dialog').open`, { label: `${leavingMember.page.name}: Rückfrage vor dem Verlassen` });
            await leavingMember.page.evaluate(`document.getElementById('leave-confirm').click()`);
            await leavingMember.page.waitFor(`!document.getElementById("join-view").hidden`, { label: `${leavingMember.page.name}: zurück auf der Einstiegsseite` });
            await page.setViewport(1280, 820);
        }
    }
    for (const [w, h, phone] of SIZES) {
        const failed = failures.get(label(w, h, phone)) ?? [];
        check(`Kachelwand ${label(w, h, phone)}: 1 bis 5 Personen vollständig auf der Bühne`, failed.length === 0, failed.slice(0, 4).join('; '));
    }

    // Mit geteiltem Bildschirm: Anna teilt, die übrigen sehen zu
    await page.setViewport(1280, 820);
    for (const member of crowd.slice(1)) {
        await member.page.evaluate(`document.getElementById('code-input').value = ${JSON.stringify(meeting.code)}`);
        await member.page.evaluate(`document.getElementById('join-form').requestSubmit()`);
        await member.page.waitFor(`!document.getElementById('room-view').hidden && document.getElementById('overlay').hidden`);
    }
    await page.waitFor(`document.querySelectorAll('#tiles .tile').length === 5`);
    await page.click('#toggle-screen');
    await page.waitFor(`document.querySelector("#tiles .tile-screen video")?.videoWidth > 0`, { label: 'Bildschirm wird geteilt' });
    for (const [w, h, phone] of SIZES) {
        await page.setViewport(w, h, { phone });
        await sleep(500);
        const m = await measure();
        const failed = problems(m, { minTile: 40 });
        if (m.tiles.length !== 6) failed.push(`${m.tiles.length} Kacheln statt 6 (Bild und fünf Kameras)`);
        const screen = m.tiles.find(([, , tw, th]) => Math.abs(tw / th - 16 / 9) < 0.02 && tw > 200);
        if (!screen) failed.push('das geteilte Bild hat nicht 16:9');
        if (m.alone) failed.push('der Hinweis „noch allein" steht, obwohl fünf im Raum sind');
        // Die Schaltfläche „Vollbild" sitzt im geteilten Bild und überdeckt nicht sein Namensschild
        if (!m.fullscreen) failed.push('die Schaltfläche „Vollbild" fehlt am geteilten Bild');
        else if (screen && !inside(m.fullscreen, screen)) failed.push('die Schaltfläche „Vollbild" ragt aus dem geteilten Bild');
        if (m.fullscreen && screen && m.labels[0] && overlaps(m.fullscreen, m.labels[0])) failed.push('die Schaltfläche „Vollbild" überdeckt das Namensschild');
        if (!screen) failed.push('das geteilte Bild hat nicht 16:9');
        check(`Geteilter Bildschirm ${label(w, h, phone)}: Bild und fünf Kameras vollständig`, failed.length === 0, failed.slice(0, 4).join('; '));
    }

    // ─── Restzeit in der Kopfzeile ───
    // Bis 720 px Breite steht nur „bis HH:MM" da, damit alles in eine Zeile passt; sonst
    // die Uhrzeit mit Restzeit. (Dass die Kopfzeile nirgends überlappt, prüft oben schon
    // jede Fenstergröße mit.)
    await page.evaluate(`window.__meetE2E.anzeige.dispatchEvent(new Event('ended'))`);
    await page.waitFor(`!document.querySelector('#tiles .tile-screen')`);
    const clockStates = {};
    for (const [w, h, phone] of [
        [390, 844, true],
        [721, 800, false],
        [1280, 820, false],
    ]) {
        await page.setViewport(w, h, { phone });
        await sleep(300);
        clockStates[w] = await page.evaluate(`(() => {
            const shown = (selector) => document.querySelector(selector).getClientRects().length > 0;
            return { bis: shown('.time-until'), lang: shown('.time-left'), text: document.querySelector('.time-until').textContent };
        })()`);
    }
    const slim = clockStates[390];
    check('am Handy zeigt die Kopfzeile das Ende als „bis HH:MM"', slim.bis && !slim.lang && /^bis \d\d:\d\d$/.test(slim.text), JSON.stringify(slim));
    check('im breiten Fenster zeigt die Kopfzeile Uhrzeit und Restzeit', [721, 1280].every((w) => clockStates[w].lang && !clockStates[w].bis), JSON.stringify(clockStates));
    await page.setViewport(1280, 820);

    // Der Chat offen ändert die Breite der Bühne: die Wand muss folgen
    await page.setViewport(1280, 820);
    await page.evaluate(`window.__meetE2E.anzeige.dispatchEvent(new Event('ended'))`);
    await page.waitFor(`!document.querySelector('#tiles .tile-screen')`);
    const before = await measure();
    await page.click('#toggle-chat');
    await page.waitFor(`!document.getElementById('chat').hidden`);
    await sleep(500);
    const after = await measure();
    check('Chat öffnen: die Kachelwand passt sich der schmaleren Bühne an', after.stage[2] < before.stage[2] && problems(after, { minTile: 40 }).length === 0, JSON.stringify({ vorher: before.stage, nachher: after.stage }));

    // Am Handy legt sich der Chat über die ganze Bühne; neben einem schmaleren Chat blieb
    // sonst ein Streifen der Kamerabilder stehen
    await page.setViewport(390, 844, { phone: true });
    await sleep(500);
    const cover = await page.evaluate(`(() => { const c = document.getElementById('chat').getBoundingClientRect(); return { chat: Math.round(c.width), fenster: innerWidth }; })()`);
    check('Chat am Handy: er deckt die Bühne über die ganze Breite', cover.chat === cover.fenster, JSON.stringify(cover));
    await page.setViewport(1280, 820);
    await page.click('#chat-close');
    for (const member of crowd) await t.close(member);

    // ─── Handy, allein im Raum ───
    // Ein echtes Touch-Gerät (Berührung statt Maus): Die Leiste „noch allein" muss zwischen
    // Bild und Bedienung passen, für den Daumen 44 px hoch sein. Kürzel gibt es dort nicht
    const finn = await t.enter('Finn', meeting.code, { phone: true });
    const f = finn.page;
    await f.waitFor('!document.getElementById("alone-hint").hidden', { label: 'Finn ist allein im Raum' });
    const alone = await f.evaluate(MEASURE);
    check(
        'Handy hochkant, allein im Raum: Hinweis und „Link kopieren" passen zwischen Bild und Bedienung',
        Boolean(alone.alone) && problems(alone, { minTile: 40 }).length === 0 && alone.aloneButton[3] >= 44,
        JSON.stringify({ leiste: alone.alone, schaltflaeche: alone.aloneButton, buehne: alone.stage, bedienung: alone.bar }),
    );
    const touch = await f.evaluate(`({ zweck: document.getElementById('toggle-screen').title, verlassen: document.getElementById('leave').title, uebersicht: document.getElementById('keys-open').hidden, du: !document.querySelector('#tiles .tile.local .tile-you').hidden, kopiert: Boolean(document.querySelector('#room-code .icon')?.getClientRects().length), zahlHoch: Math.round(document.getElementById('room-code').getBoundingClientRect().height) })`);
    check(
        'am Handy: Hinweise ohne Tastaturkürzel, keine Übersicht, das „Du" steht da, die Zahl in der Kopfzeile trifft der Daumen',
        touch.zweck === 'Bildschirm teilen' && touch.verlassen === 'Meeting verlassen' && touch.uebersicht === true && touch.du === true && touch.kopiert === false && touch.zahlHoch >= 44,
        JSON.stringify(touch),
    );
    await f.setViewport(844, 390, { phone: true });
    await sleep(500);
    const flat = await f.evaluate(MEASURE);
    check('Handy quer, allein im Raum: alles bleibt im Bild, auch mit der Leiste', Boolean(flat.alone) && problems(flat, { minTile: 40 }).length === 0, JSON.stringify({ leiste: flat.alone, buehne: flat.stage, bedienung: flat.bar, kacheln: flat.tiles }));
    await f.click('#alone-copy');
    await f.waitFor(`document.getElementById('alone-copy').textContent.includes('Link kopiert')`, { label: 'Handy: Link kopiert' });
    check('am Handy kopiert „Link kopieren" den Link', (await f.evaluate('window.__meetE2E.kopie')) === `${env.baseUrl}/${meeting.code}`, await f.evaluate('window.__meetE2E.kopie'));
    await t.close(finn);

    // ─── Volles Meeting mit 20 Personen ───
    // Anna sieht zu und teilt am Ende; die übrigen 19 sind Tabs in einem einzigen Browser.
    // Der Server lässt je Adresse 20 Beitritte in der Minute zu, darum vorher die Pause
    await sleep(61_000);
    env.setMaxParticipants(20);
    const big = await env.createMeeting({ minutes: 30 });
    const host = await t.enter('Anna', big.code);
    const guests = await t.open('Gast 2', { url: `${env.baseUrl}/${big.code}` });
    for (let number = 2; number <= 20; number += 1) {
        const tab = number === 2 ? guests.page : await guests.browser.open(`${env.baseUrl}/${big.code}`);
        tab.autoAcceptDialogs = true;
        await tab.waitFor('document.readyState === "complete" && !!document.getElementById("name-input")', { label: `Gast ${number}: Einstiegsseite` });
        await tab.evaluate(`document.getElementById('name-input').value = 'Gast ${number}'; document.getElementById('join-form').requestSubmit()`);
        await tab.waitFor(`!document.getElementById('room-view').hidden && document.getElementById('overlay').hidden`, { label: `Gast ${number} im Raum`, timeout: 40_000 });
    }
    const h = host.page;
    await h.waitFor(`document.querySelectorAll('#tiles .tile').length === 20`, { label: '20 Kacheln', timeout: 20_000 });
    const people = await h.evaluate(`document.getElementById('room-people').textContent.trim()`);
    check('20 Personen: die Kopfzeile zählt alle', people === '20 / 20', people);
    for (const [w, height, phone] of SIZES) {
        await h.setViewport(w, height, { phone });
        await sleep(1300);
        const m = await h.evaluate(MEASURE);
        const failed = problems(m, { minTile: 30 });
        if (m.tiles.length !== 20) failed.push(`${m.tiles.length} Kacheln statt 20`);
        if (m.header.at(-1)[3] > 30) failed.push(`„20 / 20" bricht in der Kopfzeile um (${m.header.at(-1)[3]} px hoch)`);
        check(`20 Personen ${label(w, height, phone)}: alle vollständig auf der Bühne`, failed.length === 0, failed.slice(0, 4).join('; '));
        if (process.env.MEET_E2E_BILDER) await h.screenshot(`${process.env.MEET_E2E_BILDER}/wand-${w}.png`);
    }
    await h.setViewport(1280, 820);
    await h.click('#toggle-screen');
    await h.waitFor(`document.querySelector("#tiles .tile-screen video")?.videoWidth > 0`, { label: 'Bildschirm wird geteilt' });
    for (const [w, height, phone] of SIZES) {
        await h.setViewport(w, height, { phone });
        await sleep(1300);
        const m = await h.evaluate(MEASURE);
        const failed = problems(m, { minTile: 20 });
        if (m.tiles.length !== 21) failed.push(`${m.tiles.length} Kacheln statt 21 (Bild und 20 Kameras)`);
        // Die kleinen Kamerabilder dürfen dem geteilten Bild nicht den Platz nehmen
        const [, , screenWidth, screenHeight] = m.tiles[0];
        if (screenWidth < m.stage[2] * 0.4 && screenHeight < m.stage[3] * 0.5) failed.push(`das geteilte Bild ist zu klein (${screenWidth}×${screenHeight}, Bühne ${m.stage})`);
        check(`20 Personen und geteilter Bildschirm ${label(w, height, phone)}: alles vollständig`, failed.length === 0, failed.slice(0, 4).join('; '));
        if (process.env.MEET_E2E_BILDER) await h.screenshot(`${process.env.MEET_E2E_BILDER}/schirm-${w}.png`);
    }
    env.setMaxParticipants(5);
}

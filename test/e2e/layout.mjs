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
    };
})()`;

// Prüft eine Messung und sammelt, was nicht passt
function problems(m, { minTile }) {
    const [width, height] = m.viewport;
    const [sx, sy, sw, sh] = m.stage;
    const inside = ([x, y, w, h], [ox, oy, ow, oh]) => x >= ox - 1 && y >= oy - 1 && x + w <= ox + ow + 1 && y + h <= oy + oh + 1;
    const issues = [];
    if (m.scale !== 1) issues.push('die Seite ist breiter als das Fenster (Maßstab ' + m.scale + ')');
    if (m.page[0] > width) issues.push('die Seite ist ' + m.page[0] + ' px breit bei ' + width + ' px Fenster');
    for (const [x, y, w, h] of m.tiles) {
        if (x < sx - 1 || y < sy - 1 || x + w > sx + sw + 1 || y + h > sy + sh + 1) issues.push(`eine Kachel ragt über die Bühne (Kachel ${[x, y, w, h]}, Bühne ${m.stage}, Fenster ${m.viewport})`);
        if (Math.min(w, h) < minTile) issues.push(`eine Kachel ist zu klein (${w}×${h})`);
        if (w === 0 || h === 0) issues.push('eine Kachel hat keine Fläche');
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
            for (const issue of problems(m, { minTile: 40 })) failed.push(issue);
            if (failed.length) failures.set(label(w, h, phone), [...(failures.get(label(w, h, phone)) ?? []), ...failed.map((issue) => `${count} Personen: ${issue}`)]);
        }
        if (count > 1) {
            // Die letzte Person geht über die Schaltfläche; ihre Seite wartet dann auf der
            // Einstiegsseite (unten kommt sie zurück)
            const leavingMember = crowd[count - 1];
            await leavingMember.page.evaluate(`document.getElementById('leave').click()`);
            await leavingMember.page.waitFor(`!document.getElementById('join-view').hidden`, { label: `${leavingMember.page.name}: zurück auf der Einstiegsseite` });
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
}

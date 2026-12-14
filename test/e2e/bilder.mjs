// Die acht Bilder für doc/ANLEITUNG.md, alle in einem Lauf, damit sie dieselbe
// Meeting-Zahl und dieselbe Uhrzeit zeigen. Aufruf: npm run test:bilder
//
// Stand der Bilder: Sonntag, 13.12.2026, 13:01 Uhr (Berliner Zeit). Das Meeting
// 269382 „Kundentermin" läuft von 13:00 bis 14:00 Uhr. Dazu steht die Uhr von Server
// und Browser fest, die Meeting-Zahl kommt aus einer Vorgabe.

import path from 'node:path';
import { inRoom, sleep } from './helfer.mjs';
import { ADMIN_PASSWORD } from './umgebung.mjs';
import { rootDir } from '../../server/config.js';

// 13:01 Uhr in Berlin am 13.12.2026
export const PICTURE_TIME = Date.parse('2026-12-13T12:01:00Z');
export const PICTURE_CODE = '269382';

// Einstellungen der Testumgebung für die Bilder: Port 3005 wie beim Entwickeln, denn
// die Adresse ist im Bild zu sehen; feste Uhr; feste Meeting-Zahl
export const PICTURE_ENV = { appPort: 3005, now: () => PICTURE_TIME, newCode: () => PICTURE_CODE };

// Einstellungen für jeden Tab: deutsche Formate, Berliner Zeit, und eine um die
// Differenz verschobene Uhr (sie läuft weiter, zeigt aber den Stand der Bilder). Das
// feine Muster des Kunstbilds bleibt aus: die Bilder der Anleitung zeigen es nicht
export const PICTURE_PAGE = {
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    pattern: false,
    init: `(() => {
        const PICTURE = ${PICTURE_TIME};
        const realNow = Date.now;
        const offset = PICTURE - realNow();
        const RealDate = Date;
        class PictureDate extends RealDate {
            constructor(...args) {
                super(...(args.length ? args : [realNow() + offset]));
            }
            static now() {
                return realNow() + offset;
            }
        }
        window.Date = PictureDate;
    })()`,
};

export async function takePictures({ env, t, check }) {
    const dir = path.join(rootDir, 'doc', 'bilder');
    const shot = async (page, name) => {
        // Die Übergänge der Oberfläche dauern 0,3 Sekunden (etwa der Leuchtrahmen eines
        // Eingabefelds nach dem Antippen): Erst danach ist das Bild fertig. Am 14.12.2026
        // zeigte ein Bild den Rahmen halb fertig
        await sleep(450);
        await page.screenshot(path.join(dir, `${name}.png`));
        console.log(`  Bild  doc/bilder/${name}.png`);
    };
    const header = (page) => page.evaluate(`document.getElementById('room-time').textContent`);

    // ─── Verwaltung ───
    const admin = (await t.openAdmin()).page;
    await shot(admin, 'verwaltung-anmeldung');
    await admin.type('#login-user', 'admin');
    await admin.type('#login-pass', ADMIN_PASSWORD);
    await admin.click('#login-button');
    await admin.waitFor(`!document.getElementById('dashboard').hidden`, { label: 'Verwaltung nach Anmeldung' });
    await admin.evaluate(`(() => {
        document.getElementById('meeting-title').value = 'Kundentermin';
        document.getElementById('meeting-start').value = '2026-12-13T13:00';
        document.getElementById('meeting-end').value = '2026-12-13T14:00';
        document.getElementById('create-form').requestSubmit();
    })()`);
    await admin.waitFor(`!document.getElementById('create-result').hidden`, { label: 'Meeting angelegt' });
    check('Verwaltung: das Meeting trägt die Zahl der Anleitung', (await admin.evaluate(`document.getElementById('result-code').textContent`)) === PICTURE_CODE);
    // Das Ergebnis reicht mit seinen zwei Schaltflächen über 820 Pixel hinaus: Für dieses
    // Bild ist das Fenster höher, damit die ganze Karte zu sehen ist
    await admin.setViewport(1280, 900);
    await shot(admin, 'verwaltung');

    // ─── Einstieg ───
    const anna = await t.open('Anna Schmidt', { url: `${env.baseUrl}/${PICTURE_CODE}` });
    await anna.page.waitFor('!document.getElementById("meeting-status").hidden', { label: 'Zustand des Meetings im Bild' });
    await anna.page.type('#name-input', 'Anna Schmidt');
    await shot(anna.page, 'einstieg');

    // ─── Meeting-Raum ───
    await anna.page.click('#join-button');
    await inRoom(anna.page);
    const ben = await t.open('Ben Schneider', { url: `${env.baseUrl}/${PICTURE_CODE}` });
    await ben.page.type('#name-input', 'Ben Schneider');
    await ben.page.click('#join-button');
    await inRoom(ben.page);
    await ben.page.waitFor(`/noch 59 min/.test(document.getElementById('room-time').textContent)`, { label: 'Restzeit 59 min' });
    await sleep(4000);
    // In der Kopfzeile steht „bis 14:00" als dritter Teil im Element; auf breiten
    // Bildschirmen ist er unsichtbar (style.css), am Handy der einzige sichtbare
    const shownTime = await header(ben.page);
    check('Raum: die Kopfzeile zeigt „14:00 Uhr · noch 59 min"', /^14:00 Uhr · noch 59 min/.test(shownTime), shownTime);
    await shot(ben.page, 'meeting-raum');

    // ─── Chat ───
    await ben.page.click('#toggle-chat');
    await ben.page.type('#chat-input', 'Hallo Anna, hörst du mich gut?');
    await ben.page.press('Enter');
    await anna.page.waitFor(`!document.getElementById('chat-badge').hidden`, { label: 'Anna sieht das Fähnchen' });
    await anna.page.click('#toggle-chat');
    await anna.page.waitFor(`document.querySelector('#chat-messages .chat-message:not(.own)') !== null`, { label: 'Anna liest die Nachricht' });
    await anna.page.type('#chat-input', 'Ja, ich höre dich klar. Bis gleich!');
    await anna.page.press('Enter');
    await anna.page.waitFor(`document.querySelectorAll('#chat-messages .chat-message.own').length === 1`);
    await sleep(600);
    await shot(anna.page, 'meeting-chat');

    // ─── Hintergrund: Auswahl (Anna), Wirkung (Ben) ───
    await anna.page.click('#chat-close');
    await anna.page.click('#toggle-hintergrund');
    await anna.page.waitFor(`document.querySelectorAll('#hintergrund-grid .hintergrund-wahl').length >= 5 && [...document.querySelectorAll('#hintergrund-grid img')].every((img) => img.complete && img.naturalWidth > 0)`, {
        label: 'Auswahl mit geladenen Vorschauen',
        timeout: 30_000,
    });
    await shot(anna.page, 'hintergrund-auswahl');

    await anna.page.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].find((el) => el.querySelector('.hintergrund-name').textContent === 'Ozean').click()`);
    await anna.page.waitFor(`document.getElementById('toggle-hintergrund').getAttribute('aria-pressed') === 'true' && document.getElementById('hintergrund-status').hidden`, { label: 'Hintergrund Ozean eingerichtet', timeout: 90_000 });
    await anna.page.click('#hintergrund-close');
    await sleep(5000);
    await shot(ben.page, 'meeting-hintergrund');

    // ─── Handy ───
    await anna.page.click('#toggle-hintergrund');
    await anna.page.evaluate(`[...document.querySelectorAll('#hintergrund-grid .hintergrund-wahl')].find((el) => el.querySelector('.hintergrund-name').textContent === 'Ohne').click()`);
    await anna.page.waitFor(`document.getElementById('toggle-hintergrund').getAttribute('aria-pressed') === 'false' && document.getElementById('hintergrund-status').hidden`, { label: 'Hintergrund aus' });
    await anna.page.click('#hintergrund-close');
    await anna.page.setViewport(390, 844, { phone: true });
    await sleep(3000);
    await shot(anna.page, 'meeting-raum-handy');
}

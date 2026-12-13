// Die Verwaltungsseite: Anmeldung, Meeting anlegen, Link, Belegung, Beenden,
// Abmelden – alles über die Seite selbst.

import { ADMIN_PASSWORD } from './umgebung.mjs';
import { sleep } from './helfer.mjs';

export const title = 'Verwaltung';

export async function run({ env, t, check }) {
    const { page } = await t.openAdmin();
    const text = (selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
    const visible = (selector) => page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return Boolean(el) && !el.hidden && el.getClientRects().length > 0; })()`);
    const row = (code) => `[...document.querySelectorAll('#meeting-rows tr')].find((el) => el.querySelector('.code')?.textContent === ${JSON.stringify(code)})`;

    check('ohne Anmeldung erscheint das Anmeldeformular', (await visible('#login-view')) && !(await visible('#dashboard')));

    // Handy quer (390 px hoch): die Karte ist enger, damit „Anmelden" ohne Blättern im Bild bleibt
    await page.setViewport(844, 390, { phone: true });
    const flat = await page.evaluate(`(() => { const r = document.getElementById('login-button').getBoundingClientRect(); return { unten: Math.round(r.bottom), fenster: innerHeight }; })()`);
    check('Anmelden im Handy-Querformat: die Schaltfläche ist ohne Blättern im Bild', flat.unten <= flat.fenster, JSON.stringify(flat));
    await page.setViewport(1280, 820);

    await page.type('#login-user', 'admin');
    await page.type('#login-pass', 'falsches-passwort-123');
    await page.click('#login-button');
    await page.waitFor(`!document.getElementById('login-message').hidden`, { label: 'Hinweis zur Anmeldung' });
    check('ein falsches Passwort wird abgelehnt, ohne zu verraten was', (await text('#login-message')) === 'Benutzername oder Passwort ist falsch.' && !(await visible('#dashboard')));

    await page.type('#login-pass', ADMIN_PASSWORD);
    await page.click('#login-button');
    await page.waitFor(`!document.getElementById('dashboard').hidden`, { label: 'Verwaltung nach Anmeldung' });
    check('mit richtigem Passwort erscheint die Liste der Meetings', (await visible('#login-view')) === false && (await visible('#dashboard')) && (await visible('#meeting-rows')));
    check('das Passwortfeld ist nach der Anmeldung leer', (await page.evaluate(`document.getElementById('login-pass').value`)) === '');

    await page.type('#meeting-title', 'Kundentermin');
    await page.click('#create-button');
    await page.waitFor(`!document.getElementById('create-result').hidden`, { label: 'Meeting angelegt' });
    const code = await text('#result-code');
    check('anlegen ergibt eine sechsstellige Zahl', /^\d{6}$/.test(code), code);
    check('anlegen zeigt den Link zur Meeting-Zahl', (await text('#result-link')) === `${env.baseUrl}/${code}`, await text('#result-link'));
    await page.waitFor(`${row(code)} !== undefined`, { label: 'neues Meeting in der Liste' });
    check('die Liste führt das neue Meeting als laufend', (await page.evaluate(`${row(code)}?.querySelector('.badge')?.textContent`)) === 'läuft');

    await page.click('#copy-button');
    await sleep(400);
    const copied = await page.evaluate(`document.getElementById('copy-button').textContent`);
    check('„Link kopieren" bestätigt oder erklärt, warum der Browser nicht kann', /Link kopiert|nicht unterstützt/.test(copied), copied);

    // Das Kopier-Symbol in der Zeile. Die Zwischenablage ist im unsichtbaren Browser nicht
    // freigegeben; der Test zeichnet auf, was die Seite hineinschreiben will
    await page.evaluate(`(() => { window.__kopiert = []; navigator.clipboard.writeText = async (text) => { window.__kopiert.push(text); }; })()`);
    await page.evaluate(`${row(code)}.querySelector('.row-copy').click()`);
    await page.waitFor(`${row(code)}.querySelector('.row-copy').title === 'Link kopiert'`, { label: 'Bestätigung am Kopier-Symbol' });
    const rowCopied = await page.evaluate(`window.__kopiert.join()`);
    check('das Kopier-Symbol in der Zeile kopiert den Link genau dieses Meetings', rowCopied === `${env.baseUrl}/${code}`, rowCopied);
    await page.waitFor(`${row(code)}.querySelector('.row-copy').title === 'Link kopieren'`, { label: 'Bestätigung am Kopier-Symbol endet', timeout: 8000 });
    check('die Bestätigung am Kopier-Symbol verschwindet nach zwei Sekunden', true);

    const guest = await t.enter('Gast', code);
    await page.waitFor(`(${row(code)}?.textContent ?? '').includes('1 / 5')`, { label: 'Belegung in der Liste', timeout: 25_000 });
    check('die Liste zeigt, wie viele gerade drin sind (1 / 5)', true);

    await page.evaluate(`(() => {
        document.getElementById('meeting-title').value = 'Falscher Zeitraum';
        document.getElementById('meeting-start').value = '2027-01-01T10:00';
        document.getElementById('meeting-end').value = '2027-01-01T09:00';
        document.getElementById('create-form').requestSubmit();
    })()`);
    await page.waitFor(`!document.getElementById('create-message').hidden`, { label: 'Hinweis zum Zeitraum' });
    check('ein unsinniger Zeitraum wird erklärt', (await text('#create-message')) === 'Das Ende muss nach dem Anfang liegen.');

    // Beenden fragt nach (confirm); der Test bejaht automatisch
    await page.evaluate(`${row(code)}.querySelector('.btn-danger').click()`);
    await page.waitFor(`${row(code)}?.querySelector('.badge')?.textContent === 'beendet'`, { label: 'Meeting als beendet', timeout: 25_000 });
    check('beenden markiert das Meeting in der Liste als beendet', true);
    check('ein beendetes Meeting hat keine Schaltfläche „Beenden" mehr', (await page.evaluate(`${row(code)}?.querySelectorAll('button').length`)) === 0);
    await guest.page.waitFor(`document.getElementById('overlay-title').textContent === 'Dieses Meeting ist beendet'`, { label: 'Gast: Meeting beendet' });
    check('beenden trennt die Person im Raum', true);

    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor('document.readyState === "complete"');
    check('die Anmeldung hält ein Neu-Laden der Seite aus', await visible('#dashboard'));

    await page.click('#logout-button');
    await page.waitFor(`!document.getElementById('login-view').hidden`);
    check('abmelden führt zurück zum Anmeldeformular', (await visible('#dashboard')) === false);
    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor('document.readyState === "complete"');
    check('nach dem Abmelden bleibt die Liste beim Neu-Laden verschlossen', !(await visible('#dashboard')));

    // ─── Schutz vor dem Durchprobieren des Passworts ───
    // Drei Fehler je Adresse sind frei, dann Wartezeit (server/lockout.js). Die Seite
    // zeigt sie an der Schaltfläche und lässt so lange keinen Versuch zu
    const wrongLogin = async () => {
        await page.evaluate(`(() => {
            document.getElementById('login-user').value = 'admin';
            document.getElementById('login-pass').value = 'falsches-passwort-123';
            document.getElementById('login-form').requestSubmit();
        })()`);
        await page.waitFor(`!document.getElementById('login-message').hidden`, { label: 'abgelehnte Anmeldung' });
    };
    const buttonState = () => page.evaluate(`({ aus: document.getElementById('login-button').disabled, text: document.getElementById('login-button').textContent })`);

    await wrongLogin();
    await wrongLogin();
    const free = await buttonState();
    check('zwei falsche Versuche: noch keine Wartezeit', free.aus === false && free.text === 'Anmelden', JSON.stringify(free));

    await wrongLogin();
    const held = await buttonState();
    check(
        'nach dem dritten Fehler nennt die Seite den Fehler und sperrt die Schaltfläche für 30 Sekunden',
        held.aus === true && /Noch (2\d|30) s warten/.test(held.text) && (await text('#login-message')) === 'Benutzername oder Passwort ist falsch.',
        JSON.stringify(held),
    );

    // Während der Wartezeit nimmt der Server auch das richtige Passwort nicht an
    const refused = await env.api('POST', '/api/admin/login', { username: 'admin', password: ADMIN_PASSWORD });
    check('während der Wartezeit nimmt der Server auch das richtige Passwort nicht', refused.status === 429 && refused.body.retryAfterSec > 0 && refused.body.retryAfterSec <= 30, `${refused.status} ${refused.text}`);

    await page.waitFor(`!document.getElementById('login-button').disabled`, { timeout: 40_000, label: 'Wartezeit zu Ende' });
    const released = await buttonState();
    check('nach der Wartezeit ist die Schaltfläche wieder frei', released.aus === false && released.text === 'Anmelden', JSON.stringify(released));

    // Handy: die Tabelle wird zu Blöcken, „Beenden" bleibt erreichbar
    await page.type('#login-user', 'admin');
    await page.type('#login-pass', ADMIN_PASSWORD);
    await page.click('#login-button');
    await page.waitFor(`!document.getElementById('dashboard').hidden`);
    check('nach der Wartezeit kommt das richtige Passwort wieder durch', await visible('#dashboard'));

    // Halb breites Fenster: Für die Tabelle ist die Karte dann zu schmal, jedes Meeting
    // wird zum Block – „Beenden" bleibt im Bild, statt hinter einer Bildlaufleiste zu liegen
    const wide = await env.createMeeting({ title: 'Halb breit', minutes: 30 });
    // Die Liste liest sich von selbst nur alle 10 oder 60 Sekunden neu (admin-list.js):
    // hier neu laden
    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor(`${row(wide.code)} !== undefined`, { label: 'Meeting für das halb breite Fenster' });
    await page.setViewport(1000, 820);
    await sleep(300);
    const half = await page.evaluate(`(() => {
        const wrap = document.querySelector('.table-wrap').getBoundingClientRect();
        const end = (${row(wide.code)}).querySelector('.btn-danger').getBoundingClientRect();
        return {
            bloecke: getComputedStyle(document.querySelector('.table tbody')).display === 'block',
            scrollt: document.querySelector('.table-wrap').scrollWidth > document.querySelector('.table-wrap').clientWidth + 1,
            beendenImBild: end.right <= wrap.right && end.left >= wrap.left,
        };
    })()`);
    check('in einem halb breiten Fenster (1000 px): Blöcke statt Tabelle, „Beenden" im Bild', half.bloecke && !half.scrollt && half.beendenImBild, JSON.stringify(half));

    await page.setViewport(390, 844, { phone: true });
    const phone = await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('#meeting-rows tr')];
        const inView = (el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; };
        return {
            tooWide: document.documentElement.scrollWidth > innerWidth,
            rows: rows.length,
            rowsFit: rows.every(inView),
            buttonsFit: rows.filter((r) => r.querySelector('button')).every((r) => inView(r.querySelector('button'))),
            // Für den Daumen: jede Schaltfläche mindestens 44 px hoch
            buttonsBig: rows.filter((r) => r.querySelector('button')).every((r) => r.querySelector('button').getBoundingClientRect().height >= 44),
        };
    })()`);
    check('Verwaltung am Handy: Blöcke statt Tabelle, alles in der Breite', !phone.tooWide && phone.rows >= 1 && phone.rowsFit && phone.buttonsFit, JSON.stringify(phone));
    check('Verwaltung am Handy: die Schaltflächen sind mindestens 44 px hoch', phone.buttonsBig === true, JSON.stringify(phone));
    await page.setViewport(1280, 820);

    await t.close(guest);
    await t.close({ page, browser: t.members.find((member) => member.page === page).browser });
}

// Die Verwaltungsseite: Anmeldung, Meeting anlegen, Link und „Meeting öffnen", Belegung,
// Zeitraum ändern, Beenden, beendete ausblenden, Abmelden – alles über die Seite selbst.

import packageInfo from '../../package.json' with { type: 'json' };
import { Connection } from './browser.mjs';
import { ADMIN_PASSWORD } from './umgebung.mjs';
import { sleep } from './helfer.mjs';

export const title = 'Verwaltung';

// Kontrastverhältnis zweier Farben (Rot, Grün, Blau), wie in raum.mjs
function contrast(one, two) {
    const luminance = ([red, green, blue]) => {
        const lin = (value) => {
            value /= 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * lin(red) + 0.7152 * lin(green) + 0.0722 * lin(blue);
    };
    const [hell, dunkel] = [luminance(one), luminance(two)].sort((x, y) => y - x);
    return (hell + 0.05) / (dunkel + 0.05);
}
const rgb = (color) => color.match(/[\d.]+/g).map(Number);

// Farbwerte von Punkten der Seite, wie sie wirklich im Bild stehen: Die Seite wird als Bild
// aufgenommen und im Browser selbst gelesen (das Bild geht als Adresse zurück in die Seite
// und auf eine Zeichenfläche). Punkte in Bildschirmpunkten von links oben
async function pixels(page, points) {
    const { data } = await page.connection.send('Page.captureScreenshot', { format: 'png' });
    return page.evaluate(`new Promise((resolve, reject) => {
        const bild = new Image();
        bild.onload = () => {
            const flaeche = document.createElement('canvas');
            flaeche.width = bild.width;
            flaeche.height = bild.height;
            const zeichnen = flaeche.getContext('2d');
            zeichnen.drawImage(bild, 0, 0);
            const masstab = bild.width / innerWidth;
            resolve(${JSON.stringify(points)}.map(({ x, y }) => [...zeichnen.getImageData(Math.round(x * masstab), Math.round(y * masstab), 1, 1).data]));
        };
        bild.onerror = () => reject(new Error('Das Bild der Seite ließ sich nicht lesen'));
        bild.src = 'data:image/png;base64,${data}';
    })`);
}

// Klickt im Browser wirklich auf ein Element, das ein Meeting in einem neuen Tab öffnet, und
// liest im neuen Tab nach: welche Adresse er zeigt und ob die Einstiegsseite des Meetings
// dasteht. Dazu, ob der Tab ohne Verweis auf die Verwaltung ist (noopener). Der Tab wird
// danach wieder geschlossen
async function openedTab(page, browser, selector, url) {
    // Die Liste kann länger sein als das Fenster: erst ins Bild holen, dann klicken
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
    await page.click(selector);
    const debug = `http://127.0.0.1:${browser.port}`;
    let tab = null;
    for (let attempt = 0; attempt < 50 && !tab; attempt++) {
        const tabs = await fetch(`${debug}/json/list`).then((response) => response.json());
        tab = tabs.find((candidate) => candidate.type === 'page' && candidate.url === url);
        if (!tab) await sleep(200);
    }
    if (!tab) return { gefunden: false };
    const connection = await Connection.open(tab.webSocketDebuggerUrl);
    let inhalt = null;
    // Der neue Tab heißt zunächst about:blank, bis seine Adresse geladen ist: Gelesen wird
    // erst, wenn die Adresse stimmt und die Seite fertig ist
    for (let attempt = 0; attempt < 50 && !(inhalt?.fertig && inhalt.adresse === url); attempt++) {
        inhalt = await connection
            .send('Runtime.evaluate', {
                expression: '({ fertig: document.readyState === "complete", einstiegsseite: !!document.getElementById("name-input"), ohneFenster: window.opener === null, adresse: location.href })',
                returnByValue: true,
            })
            .then(({ result }) => result.value)
            .catch(() => null);
        if (!(inhalt?.fertig && inhalt.adresse === url)) await sleep(200);
    }
    connection.close();
    await fetch(`${debug}/json/close/${tab.id}`);
    return { gefunden: true, ...inhalt };
}

export async function run({ env, t, check }) {
    const { page } = await t.openAdmin();
    const text = (selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
    const visible = (selector) => page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return Boolean(el) && !el.hidden && el.getClientRects().length > 0; })()`);
    const row = (code) => `[...document.querySelectorAll('#meeting-rows tr')].find((el) => el.querySelector('.code')?.textContent === ${JSON.stringify(code)})`;
    // Was ein Link zum Meeting am Ziel und im neuen Tab ausmacht: ein Verweis (A) auf den
    // Pfad der Zahl, für einen neuen Tab, ohne Verweis zurück auf die Verwaltung
    const linkOf = (expression) => page.evaluate(`(() => { const a = ${expression}; return a && { tag: a.tagName, href: a.getAttribute('href'), ziel: a.target, rel: a.rel, titel: a.title }; })()`);
    const isMeetingLink = (link, path) => link?.tag === 'A' && link.href === path && link.ziel === '_blank' && /\bnoopener\b/.test(link.rel);

    check('ohne Anmeldung erscheint das Anmeldeformular', (await visible('#login-view')) && !(await visible('#dashboard')));

    // Die Seite nennt ihre Version: die Nummer aus package.json und – nur wenn das Paket mit
    // git archive geschnürt wurde – den Stand (Nummer des Commits). Im Testlauf ist kein Stand
    // eingesetzt, also steht nur die Nummer da. Sie kommt von der Zustandsprüfung, die ohne
    // Anmeldung geht: So ist die Version schon auf der Anmeldung zu sehen
    const versionText = `Meet ${packageInfo.version}`;
    await page.waitFor(`document.getElementById('login-version')?.textContent === ${JSON.stringify(versionText)}`, { label: 'Versionsangabe der Verwaltung' });
    check('auf der Anmeldung steht die Version des laufenden Programms', (await visible('#login-version')) && (await text('#login-version')) === versionText, await text('#login-version'));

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
    check('im Dashboard steht dieselbe Version rechts im Kopf neben „Abmelden"', (await visible('#dashboard-version')) && (await text('#dashboard-version')) === versionText, await text('#dashboard-version'));
    // Im ganzen Lauf haben frühere Gruppen schon Meetings angelegt: leer muss die Liste
    // hier nicht sein. Das Häkchen ist von sich aus gesetzt
    check('die Liste blendet Beendete von sich aus aus (Häkchen gesetzt)', (await page.evaluate(`document.getElementById('hide-ended').checked`)) === true);
    check('das Passwortfeld ist nach der Anmeldung leer', (await page.evaluate(`document.getElementById('login-pass').value`)) === '');

    await page.type('#meeting-title', 'Kundentermin');
    await page.click('#create-button');
    await page.waitFor(`!document.getElementById('create-result').hidden`, { label: 'Meeting angelegt' });
    const code = await text('#result-code');
    check('anlegen ergibt eine sechsstellige Zahl', /^\d{6}$/.test(code), code);
    check('anlegen zeigt den Link zur Meeting-Zahl', (await text('#result-link')) === `${env.baseUrl}/${code}`, await text('#result-link'));

    // ─── Links zum Meeting ───
    // Die Adresse, „Meeting öffnen" und die Zahl in der Liste führen zur Einstiegsseite
    // dieses Meetings. Ihr Ziel ist der Pfad der Zahl; er steht in keiner Antwort des
    // Servers (ganz unten folgt die Prüfung mit verstellter Antwort)
    const adresse = await linkOf("document.getElementById('result-link')");
    const oeffnen = await linkOf("document.getElementById('open-button')");
    check('die Adresse und „Meeting öffnen" sind Links zum Pfad dieser Meeting-Zahl', isMeetingLink(adresse, `/${code}`) && isMeetingLink(oeffnen, `/${code}`), JSON.stringify({ adresse, oeffnen }));

    await page.waitFor(`${row(code)} !== undefined`, { label: 'neues Meeting in der Liste' });
    check('die Liste führt das neue Meeting als laufend', (await page.evaluate(`${row(code)}?.querySelector('.badge')?.textContent`)) === 'läuft');
    const zahl = await linkOf(`${row(code)}.querySelector('.row-code a')`);
    check('in der Liste ist die Zahl des laufenden Meetings ein Link, der das Meeting öffnet', isMeetingLink(zahl, `/${code}`) && zahl.titel === `Meeting ${code} öffnen`, JSON.stringify(zahl));

    // ─── Lesbarkeit der Links ───
    // Der Kontrast der beiden Text-Links (Adresse, Zahl in der Liste), gerechnet aus der
    // Schriftfarbe, die der Browser angibt, und der Farbe, die im Bild der Seite neben der
    // Schrift wirklich steht (die Karte ist durchscheinend, ihr Grund ist eine Mischung).
    // Verlangt für Schrift dieser Größe: mindestens 4,5 : 1
    const grundNeben = async (expression, seite) => {
        const ort = await page.evaluate(`(() => {
            const el = ${expression};
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            const kasten = document.getElementById('create-result').getBoundingClientRect();
            return {
                farbe: getComputedStyle(el).color,
                // Neben der Schrift, in derselben Zeile: dort steht der Grund der Schrift
                x: ${seite === 'links' ? 'r.left - 4' : 'r.right + 10'},
                y: r.top + r.height / 2,
                imBild: r.top >= 0 && r.bottom <= innerHeight,
                frei: ${seite === 'links' ? 'true' : 'r.right + 10 <= kasten.right - 20'},
            };
        })()`);
        const [[red, green, blue, alpha]] = await pixels(page, [{ x: ort.x, y: ort.y }]);
        return { ...ort, grund: [red, green, blue], alpha, verhaeltnis: contrast(rgb(ort.farbe), [red, green, blue]) };
    };
    const lesbar = [await grundNeben("document.getElementById('result-link')", 'rechts'), await grundNeben(`${row(code)}.querySelector('.row-code a')`, 'links')];
    check(
        'die Adresse und die Zahl in der Liste sind auf ihrer Fläche gut lesbar (mindestens 4,5 : 1, im Bild der Seite gemessen)',
        lesbar.every((link) => link.imBild && link.frei && link.alpha === 255 && link.verhaeltnis >= 4.5),
        JSON.stringify(lesbar),
    );

    // Ein Klick auf jeden der drei Links öffnet die Einstiegsseite des Meetings in einem
    // neuen Tab; die Verwaltung bleibt im ersten Tab
    const browser = t.members.find((member) => member.page === page).browser;
    const einstieg = `${env.baseUrl}/${code}`;
    const tabs = [];
    for (const [name, selector] of [['„Meeting öffnen"', '#open-button'], ['die Adresse', '#result-link'], ['die Zahl in der Liste', `#meeting-rows a.code-link[href="/${code}"]`]]) {
        const tab = await openedTab(page, browser, selector, einstieg);
        tabs.push(tab);
        check(`${name} öffnet die Einstiegsseite des Meetings in einem neuen Tab`, tab.gefunden && tab.fertig && tab.einstiegsseite && tab.adresse === einstieg, JSON.stringify(tab));
    }
    check('keiner der neuen Tabs hat einen Verweis auf die Verwaltung (noopener)', tabs.length === 3 && tabs.every((tab) => tab.ohneFenster), JSON.stringify(tabs));
    await page.evaluate('window.scrollTo(0, 0)');
    check('die Verwaltung bleibt beim Öffnen im ersten Tab', (await visible('#dashboard')) && (await page.evaluate('location.pathname')) === '/admin');

    await page.evaluate(`document.getElementById('copy-button').scrollIntoView({ block: 'center' })`);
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

    // ─── Zeitraum ändern ───
    // Ein laufendes Meeting wird verlängert. Die Person im Raum muss es ohne Neuladen
    // erfahren: Sonst meldete ihre Seite zur alten Zeit „Das Meeting wird beendet…"
    const roomTime = () => guest.page.evaluate(`document.getElementById('room-time').textContent`);
    const beforeChange = await roomTime();
    await page.evaluate(`${row(code)}.querySelector('button[title="Zeitraum ändern"]').click()`);
    await page.waitFor(`document.getElementById('window-dialog').open`, { label: 'Fenster „Zeitraum ändern"' });
    const opened = await page.evaluate(`({ anfangFest: document.getElementById('window-start').disabled, hinweis: document.getElementById('window-hinweis').textContent, felder: [document.getElementById('window-start').value.length, document.getElementById('window-end').value.length] })`);
    check(
        'Zeitraum ändern: das Fenster zeigt den laufenden Zeitraum, der Anfang eines laufenden Meetings steht fest',
        opened.anfangFest === true && opened.felder.every((length) => length === 16) && opened.hinweis === 'Das Meeting läuft. Das Ende lässt sich verschieben. Ist dann noch jemand drin, läuft es weiter.',
        JSON.stringify(opened),
    );

    // Unsinniger neuer Zeitraum: Die Erklärung steht im Fenster, es bleibt offen, nichts ändert sich
    await page.evaluate(`(() => { document.getElementById('window-end').value = document.getElementById('window-start').value; document.getElementById('window-form').requestSubmit(); })()`);
    await page.waitFor(`!document.getElementById('window-message').hidden`, { label: 'Erklärung zum neuen Zeitraum' });
    check(
        'Zeitraum ändern: ein unsinniger Zeitraum wird im Fenster erklärt und ändert nichts',
        (await text('#window-message')) === 'Das Ende muss nach dem Anfang liegen.' && (await page.evaluate(`document.getElementById('window-dialog').open`)) && (await roomTime()) === beforeChange,
        `${await text('#window-message')} / ${await roomTime()}`,
    );

    // Verlängern: bis 90 Minuten ab jetzt
    const newEnd = await page.evaluate(`(() => {
        const bis = new Date(Math.floor(Date.now() / 60000) * 60000 + 90 * 60000);
        const pad = (number) => String(number).padStart(2, '0');
        return (document.getElementById('window-end').value = bis.getFullYear() + '-' + pad(bis.getMonth() + 1) + '-' + pad(bis.getDate()) + 'T' + pad(bis.getHours()) + ':' + pad(bis.getMinutes()));
    })()`);
    const newEndClock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(newEnd));
    await page.evaluate(`document.getElementById('window-form').requestSubmit()`);
    await page.waitFor(`!document.getElementById('window-dialog').open`, { label: 'Fenster nach dem Übernehmen zu' });
    check('Zeitraum ändern: „Übernehmen" schließt das Fenster ohne Fehler', await page.evaluate(`document.getElementById('window-message').hidden`));
    // In der Liste bleiben Uhrzeit und „Uhr" durch ein geschütztes Leerzeichen beisammen
    await page.waitFor(`(${row(code)}?.textContent ?? '').includes(${JSON.stringify(`${newEndClock}\u00A0Uhr`)})`, { label: 'neuer Zeitraum in der Liste' });
    check('die Liste zeigt den neuen Zeitraum', true);
    await guest.page.waitFor(`/noch 1 h (29|30|31) min/.test(document.getElementById('room-time').textContent)`, { label: 'Gast: neues Ende in der Kopfzeile', timeout: 8000 });
    check(
        'Zeitraum ändern: die Person im Raum erfährt das neue Ende, ohne den Raum zu verlassen',
        (await roomTime()).endsWith(`bis ${newEndClock}`) && (await guest.page.evaluate(`document.getElementById('overlay').hidden && !document.getElementById('room-view').hidden`)) && (await guest.page.evaluate(`document.getElementById('room-time').title`)).includes(`${newEndClock} Uhr`),
        `${await roomTime()} / ${await guest.page.evaluate(`document.getElementById('room-time').title`)}`,
    );

    await page.evaluate(`(() => {
        document.getElementById('meeting-title').value = 'Falscher Zeitraum';
        document.getElementById('meeting-start').value = '2027-01-01T10:00';
        document.getElementById('meeting-end').value = '2027-01-01T09:00';
        document.getElementById('create-form').requestSubmit();
    })()`);
    await page.waitFor(`!document.getElementById('create-message').hidden`, { label: 'Hinweis zum Zeitraum' });
    check('ein unsinniger Zeitraum wird erklärt', (await text('#create-message')) === 'Das Ende muss nach dem Anfang liegen.');

    // ─── Permanentes Meeting ───
    await page.evaluate(`document.getElementById('meeting-permanent').click()`);
    check('permanent: Von und Bis verschwinden', !(await visible('#meeting-window')));
    await page.type('#meeting-title', 'Familie');
    await page.evaluate(`document.getElementById('create-button').scrollIntoView({ block: 'center' })`);
    await page.click('#create-button');
    await page.waitFor(`document.getElementById('result-code').textContent.length === 8`, { label: 'permanentes Meeting angelegt' });
    const immer = await text('#result-code');
    check('permanent: anlegen ergibt eine achtstellige Zahl ohne Zeitraum', /^\d{8}$/.test(immer) && (await text('#result-time')) === 'permanent, läuft nicht ab', immer);
    const passt = await page.evaluate(`(() => { const el = document.getElementById('result-code'); return el.scrollWidth <= el.clientWidth; })()`);
    check('permanent: die achtstellige Zahl passt in ihre Karte', passt);
    await page.waitFor(`${row(immer)} !== undefined`, { label: 'permanentes Meeting in der Liste' });
    check('permanent: die Zeile sagt „Permanent" und bietet nur „Beenden"', (await page.evaluate(`${row(immer)}.children[1].textContent + '|' + [...${row(immer)}.querySelectorAll('.row-actions button')].map((el) => el.textContent).join()`)) === 'Permanent|Beenden');
    const familie = await t.enter('Oma', immer);
    check('permanent: im Raum steht statt der Restzeit „Permanentes Meeting"', (await familie.page.evaluate(`document.querySelector('#room-time .time-left').textContent`)) === 'Permanentes Meeting');
    await t.close(familie);
    await page.evaluate(`${row(immer)}.querySelector('.btn-danger').click()`);
    await page.waitFor(`${row(immer)} === undefined`, { label: 'permanentes Meeting beendet', timeout: 25_000 });
    await page.evaluate(`document.getElementById('meeting-permanent').click()`);
    check('permanent: ohne Häkchen sind Von und Bis wieder da', await visible('#meeting-window'));

    // Beenden fragt nach (confirm); der Test bejaht automatisch
    await page.evaluate(`${row(code)}.querySelector('.btn-danger').click()`);
    // Beendete sind standardmäßig ausgeblendet: Die Zeile verschwindet aus der Liste. Ist
    // sie die einzige, steht unter der Tabelle, dass es ausgeblendete gibt
    await page.waitFor(`${row(code)} === undefined`, { label: 'Meeting als beendet', timeout: 25_000 });
    const hiddenNote = await page.evaluate(`({ versteckt: document.getElementById('meetings-empty').hidden, text: document.getElementById('meetings-empty').textContent, zeilen: document.querySelectorAll('#meeting-rows tr').length })`);
    check(
        'beenden nimmt das Meeting aus der Liste, beendete sind von sich aus ausgeblendet',
        hiddenNote.zeilen > 0 || (!hiddenNote.versteckt && /^\d+ (beendetes Meeting ist|beendete Meetings sind) ausgeblendet\.$/.test(hiddenNote.text)),
        JSON.stringify(hiddenNote),
    );
    await page.click('#hide-ended');
    await page.waitFor(`${row(code)}?.querySelector('.badge')?.textContent === 'beendet'`, { label: 'beendetes Meeting eingeblendet' });
    check('ohne Häkchen stehen beendete Meetings wieder in der Liste', true);
    check('ein beendetes Meeting hat keine Schaltfläche „Beenden" mehr', (await page.evaluate(`${row(code)}?.querySelectorAll('button').length`)) === 0);
    check('ein beendetes Meeting zeigt seine Zahl als Text, ohne Link', (await page.evaluate(`${row(code)}?.querySelectorAll('a').length`)) === 0);
    check('die Meldung über der Liste ist mit dem Meeting weg', (await page.evaluate(`document.getElementById('meetings-empty').hidden`)) === true);
    await page.click('#hide-ended');
    await page.waitFor(`${row(code)} === undefined`, { label: 'beendetes Meeting wieder ausgeblendet' });
    check('das Häkchen blendet es wieder aus', true);
    await guest.page.waitFor(`document.getElementById('overlay-title').textContent === 'Dieses Meeting ist beendet'`, { label: 'Gast: Meeting beendet' });
    check('beenden trennt die Person im Raum', true);

    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor('document.readyState === "complete"');
    check('die Anmeldung hält ein Neu-Laden der Seite aus', await visible('#dashboard'));

    await page.click('#logout-button');
    await page.waitFor(`!document.getElementById('login-view').hidden`);
    check('abmelden führt zurück zum Anmeldeformular', (await visible('#dashboard')) === false);

    // ─── Nach dem Abmelden im selben Tab wieder anmelden ───
    // Beim Anmelden schaltet die Seite „Anmelden" ab, damit niemand doppelt klickt. Nach
    // einer gelungenen Anmeldung blieb die Schaltfläche abgeschaltet: Wer sich dann
    // abmeldete, stand vor einem Formular, dessen Schaltfläche weder Klick noch Enter
    // annahm, und kein einziger Anmeldeversuch ging zum Server. Erst ein Neu-Laden half.
    // Hier kommt bewusst kein Neu-Laden dazwischen, und es wird wirklich geklickt. Diese
    // Seite wurde eben neu geladen, ihre Schaltfläche ist also noch frei: Die erste
    // Anmeldung schaltet sie zum ersten Mal ab – erst danach zeigt sich der Fehler
    const meldeAn = async (label) => {
        await page.type('#login-user', 'admin');
        await page.type('#login-pass', ADMIN_PASSWORD);
        await page.click('#login-button');
        await page.waitFor(`!document.getElementById('dashboard').hidden`, { label });
    };
    const meldeAb = async () => {
        await page.click('#logout-button');
        await page.waitFor(`!document.getElementById('login-view').hidden`);
    };
    await meldeAn('Anmeldung in dieser Seite');
    await meldeAb();
    check('nach dem Abmelden ist „Anmelden" wieder frei (nicht abgeschaltet)', (await page.evaluate(`document.getElementById('login-button').disabled`)) === false);
    await meldeAn('erneute Anmeldung im selben Tab');
    check('im selben Tab lässt sich nach dem Abmelden wieder anmelden, ohne die Seite neu zu laden', (await visible('#dashboard')) && !(await visible('#login-view')));

    // Ist die Anmeldung nicht mehr gültig, während die Liste offen ist (etwa nach einem
    // Neustart des Servers), zeigt die Seite ebenfalls das Formular: Auch dann muss
    // „Anmelden" frei sein. Hier wird die Anmeldung hinter dem Rücken der Seite beendet;
    // das Neuladen der Liste (alle 10 Sekunden, solange ein Meeting läuft) stößt es an
    await page.evaluate(`(() => {
        document.getElementById('meeting-title').value = 'Nicht mehr angemeldet';
        document.getElementById('create-form').requestSubmit();
    })()`);
    // Scheitert das Anlegen hier, soll der Lauf sagen, was die Seite zeigt, statt nur
    // eine Zeitüberschreitung zu melden (ein stummer Klick blieb einmal unerklärt)
    let angelegt = true;
    try {
        await page.waitFor(`!document.getElementById('create-result').hidden && document.getElementById('result-code').textContent !== ${JSON.stringify(code)}`, { label: 'Meeting für die Prüfung der abgelaufenen Anmeldung' });
    } catch {
        angelegt = false;
    }
    const anlegeSeite = await page.evaluate(`({ meldung: document.getElementById('create-message').hidden ? '' : document.getElementById('create-message').textContent, anlegenAus: document.getElementById('create-button').disabled, zahl: document.getElementById('result-code').textContent, start: document.getElementById('meeting-start').value, ende: document.getElementById('meeting-end').value })`);
    check('direkt nach einer erneuten Anmeldung lässt sich ein Meeting anlegen', angelegt, JSON.stringify(anlegeSeite));
    const verloren = await text('#result-code');
    await page.evaluate(`fetch('/api/admin/logout', { method: 'POST' })`);
    await page.waitFor(`!document.getElementById('login-view').hidden`, { label: 'Formular, weil die Anmeldung nicht mehr gilt', timeout: 25_000 });
    check('gilt die Anmeldung nicht mehr, erscheint das Formular mit freier Schaltfläche „Anmelden"', (await visible('#dashboard')) === false && (await page.evaluate(`document.getElementById('login-button').disabled`)) === false);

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
            // Auch die zweite Schaltfläche einer Zeile („Zeitraum" neben „Beenden") bleibt in der Breite
            allButtonsFit: rows.every((r) => [...r.querySelectorAll('button')].every(inView)),
            actions: rows.map((r) => [...r.querySelectorAll('.row-actions button')].map((button) => button.textContent)),
            // Für den Daumen: jede Schaltfläche mindestens 44 px hoch
            buttonsBig: rows.filter((r) => r.querySelector('button')).every((r) => [...r.querySelectorAll('button')].every((button) => button.getBoundingClientRect().height >= 44)),
            // Dasselbe für die Zahl als Link: mindestens 44 px hoch und breit
            codeLinks: rows.filter((r) => !r.classList.contains('status-ended')).map((r) => { const a = r.querySelector('.row-code a'); if (!a) return null; const box = a.getBoundingClientRect(); return { hoch: box.height, breit: box.width, imBild: inView(a) }; }),
        };
    })()`);
    check('Verwaltung am Handy: Blöcke statt Tabelle, alles in der Breite', !phone.tooWide && phone.rows >= 1 && phone.rowsFit && phone.buttonsFit && phone.allButtonsFit, JSON.stringify(phone));
    check('Verwaltung am Handy: jede Zeile bietet „Zeitraum" und „Beenden" nebeneinander', phone.actions.some((labels) => labels.join() === 'Zeitraum,Beenden'), JSON.stringify(phone.actions));
    check('Verwaltung am Handy: die Schaltflächen sind mindestens 44 px hoch', phone.buttonsBig === true, JSON.stringify(phone));
    check('Verwaltung am Handy: jedes nicht beendete Meeting zeigt die Zahl als Link, mindestens 44 px hoch und breit', phone.codeLinks.length >= 1 && phone.codeLinks.every((link) => link && link.hoch >= 44 && link.breit >= 44 && link.imBild), JSON.stringify(phone.codeLinks));

    // Am Handy angelegt: Adresse, „Meeting öffnen" und „Link kopieren" bleiben in der Breite
    // der Karte, die Schaltflächen sind mindestens 44 px hoch
    await page.evaluate("document.getElementById('create-button').scrollIntoView({ block: 'center' })");
    await page.type('#meeting-title', 'Am Handy');
    await page.click('#create-button');
    await page.waitFor(`!document.getElementById('create-result').hidden`, { label: 'Meeting am Handy angelegt' });
    const handyKarte = await page.evaluate(`(() => {
        const kasten = document.getElementById('create-result').getBoundingClientRect();
        const innerhalb = (el) => { const r = el.getBoundingClientRect(); return r.left >= kasten.left && r.right <= kasten.right && r.right <= innerWidth; };
        return {
            zuBreit: document.documentElement.scrollWidth > innerWidth,
            adresse: innerhalb(document.getElementById('result-link')),
            oeffnen: innerhalb(document.getElementById('open-button')),
            schaltflaechen: ['open-button', 'copy-button'].map((id) => ({ id, innerhalb: innerhalb(document.getElementById(id)), hoch: document.getElementById(id).getBoundingClientRect().height })),
        };
    })()`);
    check('am Handy angelegt: Adresse und „Meeting öffnen" bleiben in der Breite der Karte, die Schaltflächen sind mindestens 44 px hoch', !handyKarte.zuBreit && handyKarte.adresse && handyKarte.oeffnen && handyKarte.schaltflaechen.every((flaeche) => flaeche.innerhalb && flaeche.hoch >= 44), JSON.stringify(handyKarte));
    const handy = await text('#result-code');
    await page.setViewport(1280, 820);

    // ─── Wer vor dem Anfang versucht hat ───
    // Drei Gäste klopfen vor dem Beginn an. Keiner kommt hinein, die Verwaltung soll aber
    // später sehen, wer es wann versucht hat
    const wartend = await env.createMeeting({ title: 'Wartende', startsIn: 20, minutes: 30 });
    const knock = (name) => env.api('POST', '/api/join', { code: wartend.code, name });
    const knocked = await knock('Früh Kömmling');
    await knock('Ben Born');
    await knock('Früh Kömmling');
    check('vor dem Anfang kommt niemand hinein, die Antwort nennt den geplanten Anfang', knocked.status === 409 && knocked.body.startsAt === wartend.startsAt, `${knocked.status}`);
    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor(`${row(wartend.code)}?.querySelector('.early-visitors') !== undefined`, { label: 'Wartende in der Liste' });
    const waitedText = await page.evaluate(`${row(wartend.code)}.querySelector('.early-visitors').textContent`);
    const waited = (await env.api('GET', '/api/admin/meetings')).body.meetings.find((meeting) => meeting.code === wartend.code);
    const clockInPage = (iso) => page.evaluate(`new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(${JSON.stringify(iso)}))`);
    check(
        'die Liste zeigt unter dem Meeting, wer vor dem Anfang versucht hat beizutreten, mit Zahl der Versuche und Uhrzeit',
        waitedText === `Vor Beginn versucht: Früh Kömmling (2×, zuletzt ${await clockInPage(waited.early[0].lastAt)} Uhr), Ben Born (${await clockInPage(waited.early[1].lastAt)} Uhr)`,
        waitedText,
    );
    const waitedFits = await page.evaluate(`(() => {
        const line = (${row(wartend.code)}).querySelector('.early-visitors');
        const box = line.getBoundingClientRect();
        const card = line.closest('.card').getBoundingClientRect();
        return { imBild: box.left >= card.left && box.right <= card.right + 1, lesbar: line.getClientRects().length > 0 };
    })()`);
    check('die Zeile mit den Wartenden bleibt in der Breite der Karte', waitedFits.imBild && waitedFits.lesbar, JSON.stringify(waitedFits));

    // Handy: die Zeile wird im Block zur eigenen Zeile über die ganze Breite, so breit wie
    // die Zeile mit dem Zeitraum, und unter den Schaltflächen. Teilt sie sich die Zeile mit
    // ihnen, bleibt ein schmaler Streifen, und jeder Name bricht dreimal
    await page.setViewport(390, 844, { phone: true });
    const waitedPhone = await page.evaluate(`(() => {
        const line = (${row(wartend.code)}).querySelector('.early-visitors');
        const box = line.getBoundingClientRect();
        const zeit = (${row(wartend.code)}).querySelector(':scope > td:nth-child(2)').getBoundingClientRect();
        const schaltflaechen = (${row(wartend.code)}).querySelector('.row-actions').getBoundingClientRect();
        return {
            imBild: box.left >= 0 && box.right <= innerWidth,
            soBreitWieDerZeitraum: Math.abs(box.width - zeit.width) < 1 && Math.abs(box.left - zeit.left) < 1,
            unterDenSchaltflaechen: box.top >= schaltflaechen.bottom,
            text: line.textContent.length > 20,
        };
    })()`);
    check(
        'am Handy steht die Zeile mit den Wartenden in einer eigenen Zeile über die ganze Breite, unter den Schaltflächen',
        waitedPhone.imBild && waitedPhone.soBreitWieDerZeitraum && waitedPhone.unterDenSchaltflaechen && waitedPhone.text,
        JSON.stringify(waitedPhone),
    );

    // Elf verschiedene Personen klopfen an: Zehn stehen in der Zeile, die elfte zählt nur
    // mit. Gemessen am Handy, dem engsten Fall
    const viele = await env.createMeeting({ title: 'Viele Wartende', startsIn: 25, minutes: 30 });
    for (const name of ['Anton Augsburg', 'Berta Brach', 'Cäsar Celle', 'Dora Dessau', 'Emil Erfurt', 'Frieda Frankfurt', 'Gustav Gera', 'Heinz Hamm', 'Ida Ilmenau', 'Jutta Jena', 'Kurt Kiel']) {
        await env.api('POST', '/api/join', { code: viele.code, name });
    }
    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor(`${row(viele.code)}?.querySelector('.early-visitors') !== undefined`, { label: 'elf Wartende in der Liste' });
    const many = await page.evaluate(`(() => {
        const line = (${row(viele.code)}).querySelector('.early-visitors');
        const box = line.getBoundingClientRect();
        const card = line.closest('.card').getBoundingClientRect();
        const zeit = (${row(viele.code)}).querySelector(':scope > td:nth-child(2)').getBoundingClientRect();
        return { text: line.textContent, inDerKarte: box.left >= card.left && box.right <= card.right + 1, ueberDemZeitraum: box.bottom <= zeit.top };
    })()`);
    check(
        'elf Wartende: die Zeile nennt zehn mit Uhrzeit und die Gesamtzahl, die elfte Person steht nur in der Zahl',
        /^Vor Beginn versucht: Anton Augsburg \(\d{2}:\d{2} Uhr\), Berta Brach \(/.test(many.text) &&
            many.text.includes('Jutta Jena (') &&
            !many.text.includes('Kurt Kiel') &&
            many.text.endsWith(' – insgesamt 11 Versuche'),
        many.text,
    );
    check('elf Wartende am Handy: die Zeile bleibt in der Breite der Karte und endet über dem Zeitraum', many.inDerKarte && many.ueberDemZeitraum, JSON.stringify(many));
    await page.setViewport(1280, 820);

    // ─── Das Ziel der Links steht in keiner Antwort des Servers ───
    // Hier verändert der Test die Antworten des Servers, bevor die Seite sie liest. Der
    // Server der Testumgebung ist in Ordnung; die Seite soll aber auch einer verstellten
    // Antwort nicht trauen. Erst nennt die Antwort eine fremde Adresse, dann eine Zahl, die
    // keine Meeting-Zahl ist
    await page.evaluate(`(() => {
        const echt = window.fetch.bind(window);
        window.__falsch = null;
        window.fetch = async (adresse, einstellungen) => {
            const antwort = await echt(adresse, einstellungen);
            const art = window.__falsch;
            if (!art || adresse !== '/api/admin/meetings') return antwort;
            const daten = await antwort.json();
            if ((einstellungen?.method ?? 'GET') === 'POST') {
                window.__echteZahl = daten.meeting.code;
                if (art === 'adresse') daten.meeting.url = 'https://boese.example/' + daten.meeting.code;
                else daten.meeting.code = '12a456';
            } else if (art === 'zahl') {
                // Die Liste bekommt dieselbe falsche Zahl für dasselbe Meeting
                for (const meeting of daten.meetings) if (meeting.code === window.__echteZahl) meeting.code = '12a456';
            }
            return new Response(JSON.stringify(daten), { status: antwort.status, headers: { 'Content-Type': 'application/json' } });
        };
    })()`);

    await page.evaluate("window.__falsch = 'adresse'");
    await page.evaluate("document.getElementById('meeting-title').scrollIntoView({ block: 'center' })");
    await page.type('#meeting-title', 'Fremde Adresse');
    await page.click('#create-button');
    // Die verstellte Antwort muss wirklich angekommen sein, sonst beweist die Prüfung nichts
    await page.waitFor("document.getElementById('result-link').textContent.startsWith('https://boese.example/')", { label: 'fremde Adresse kommt an' });
    const fremd = await text('#result-code');
    await page.waitFor(`${row(fremd)}?.querySelector('.row-code a')?.textContent === ${JSON.stringify(fremd)}`, { label: 'Meeting mit der fremden Adresse in der Liste' });
    const verlegt = {
        adresse: await linkOf("document.getElementById('result-link')"),
        oeffnen: await linkOf("document.getElementById('open-button')"),
        zahl: await linkOf(`${row(fremd)}.querySelector('.row-code a')`),
    };
    check(
        'verstellte Antwort mit fremder Adresse: alle drei Links führen trotzdem nur zum Pfad der Meeting-Zahl',
        [verlegt.adresse, verlegt.oeffnen, verlegt.zahl].every((link) => isMeetingLink(link, `/${fremd}`)),
        JSON.stringify(verlegt),
    );

    await page.evaluate("window.__falsch = 'zahl'");
    await page.type('#meeting-title', 'Falsche Zahl');
    await page.click('#create-button');
    await page.waitFor("document.getElementById('result-code').textContent === '12a456'", { label: 'falsche Zahl kommt an' });
    await page.waitFor(`${row('12a456')} !== undefined`, { label: 'Zeile mit der falschen Zahl' });
    const ohneZiel = await page.evaluate(`({
        adresse: document.getElementById('result-link').getAttribute('href'),
        oeffnen: document.getElementById('open-button').hidden && document.getElementById('open-button').getClientRects().length === 0,
        zeile: { links: ${row('12a456')}.querySelectorAll('a').length, zahl: ${row('12a456')}.querySelector('.code').tagName },
    })`);
    check(
        'verstellte Antwort ohne Meeting-Zahl: es gibt keinen Link, die Zahl bleibt Text und „Meeting öffnen" bleibt verborgen',
        ohneZiel.adresse === null && ohneZiel.oeffnen && ohneZiel.zeile.links === 0 && ohneZiel.zeile.zahl === 'SPAN',
        JSON.stringify(ohneZiel),
    );
    const falsch = await page.evaluate('window.__echteZahl');

    // Aufräumen: die Antworten laufen wieder unverändert, die Meetings dieser Prüfungen enden
    await page.goto(`${env.baseUrl}/admin`);
    await page.waitFor('document.readyState === "complete"');
    await env.login();
    for (const meeting of [handy, fremd, falsch, verloren, wartend.code, viele.code]) {
        const ended = await env.api('POST', `/api/admin/meetings/${meeting}/end`);
        if (!ended.ok) throw new Error(`Meeting ${meeting} der Link-Prüfungen ließ sich nicht beenden: ${ended.status} ${ended.text}`);
    }

    await t.close(guest);
    await t.close({ page, browser: t.members.find((member) => member.page === page).browser });
}

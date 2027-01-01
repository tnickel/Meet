// Die Einstiegsseite: was Gäste sehen, bevor sie im Raum sind.

import { sleep } from './helfer.mjs';
import { ADMIN_PASSWORD } from './umgebung.mjs';

export const title = 'Einstiegsseite';

export async function run({ env, t, check }) {
    const active = await env.createMeeting({ minutes: 30 });
    const { page } = await t.open('Prüfer', { url: `${env.baseUrl}/${active.code}` });
    const message = () => page.evaluate(`document.getElementById('join-message').hidden ? '' : document.getElementById('join-message').textContent`);
    const tryJoin = async (code) => {
        await page.type('#code-input', code);
        await page.click('#join-button');
        await page.waitFor('!document.getElementById("join-message").hidden', { label: 'Hinweis auf der Einstiegsseite' });
        return message();
    };

    // ─── Der Punkt mit dem Zustand des Meetings ───
    // Grün: offen. Rot mit Uhrzeit: beginnt erst später. Grau: beendet oder keine Zahl
    const statusNow = () =>
        page.evaluate(`(() => {
            const line = document.getElementById('meeting-status');
            return {
                versteckt: line.hidden,
                zustand: line.dataset.state,
                text: document.getElementById('meeting-status-text').textContent,
                punkt: getComputedStyle(line.querySelector('.status-dot')).backgroundColor,
            };
        })()`);
    const waitStatus = (state, options) =>
        page.waitFor(
            `!document.getElementById('meeting-status').hidden && document.getElementById('meeting-status').dataset.state === ${JSON.stringify(state)}`,
            { label: `Punkt: ${state}`, ...options },
        );
    // Die Uhrzeit einer Zeitangabe, so wie die Seite sie schreibt
    const clockInPage = (iso) => page.evaluate(`new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(${JSON.stringify(iso)}))`);

    check('/<Zahl> füllt die Meeting-Zahl ein', (await page.evaluate(`document.getElementById('code-input').value`)) === active.code);
    check('die Einstiegsseite verlinkt die Verwaltung', (await page.evaluate(`document.querySelector('a[href="/admin"]')?.textContent`)) === 'Verwaltung');

    await waitStatus('active');
    const green = await statusNow();
    check(
        'ein offenes Meeting zeigt einen grünen Punkt: „Das Meeting ist geöffnet."',
        green.versteckt === false && green.text === 'Das Meeting ist geöffnet.' && green.punkt === 'rgb(52, 211, 153)',
        JSON.stringify(green),
    );

    // Eingefügtes kommt oft mit Leerzeichen oder Text daher („483 921", „Zahl: 123456").
    // Die Beispiele bauen auf der Zahl des offenen Meetings auf: Jede andere wäre eine
    // weitere Zahl, nach der die Seite fragt (siehe unten, die Begrenzung)
    const [head, tail] = [active.code.slice(0, 3), active.code.slice(3)];
    const typed = async (text) => {
        await page.type('#code-input', text);
        return page.evaluate(`document.getElementById('code-input').value`);
    };
    check('eingefügte Zahl mit Leerzeichen bleibt vollständig', (await typed(`${head} ${tail}`)) === active.code);
    check('eingefügte Zahl mit Text davor: nur die Zahl bleibt', (await typed(`Zahl: ${active.code}`)) === active.code);
    check('von einer längeren Zahl bleiben nur acht Ziffern', (await typed(`ab${active.code}cd567`)) === `${active.code}56`);

    await page.type('#code-input', active.code);
    await page.click('#join-button');
    await sleep(600);
    check(
        'ohne Namen kommt ein Hinweis, der Raum bleibt zu',
        (await message()) === 'Bitte Namen und die 6- oder 8-stellige Meeting-Zahl eingeben.' && (await page.evaluate(`document.getElementById('room-view').hidden`)),
        await message(),
    );

    await page.type('#name-input', 'Prüfer');
    check('unbekannte Zahl wird erklärt', (await tryJoin('000000')) === 'Kein Meeting mit dieser Zahl gefunden.');
    await waitStatus('unknown');
    const unknown = await statusNow();
    check(
        'eine Zahl ohne Meeting sagt es am Punkt, ohne roten Schein: „Kein Meeting mit dieser Zahl gefunden."',
        unknown.zustand === 'unknown' && unknown.text === 'Kein Meeting mit dieser Zahl gefunden.' && unknown.punkt !== 'rgb(239, 68, 68)',
        JSON.stringify(unknown),
    );

    const later = await env.createMeeting({ startsIn: 30, minutes: 30 });
    check('vor dem Beginn nennt es den Anfang', /^Das Meeting beginnt am .+Uhr\.$/.test(await tryJoin(later.code)), await message());
    await waitStatus('scheduled');
    const red = await statusNow();
    check(
        'ein geplantes Meeting zeigt einen roten Punkt und den geplanten Anfang mit Uhrzeit',
        red.versteckt === false &&
            red.punkt === 'rgb(239, 68, 68)' &&
            /^Das Meeting beginnt am (Mo|Di|Mi|Do|Fr|Sa|So)\., \d{2}\.\d{2}\., \d{2}:\d{2} Uhr\.$/.test(red.text) &&
            red.text.endsWith(`${await clockInPage(later.startsAt)} Uhr.`),
        JSON.stringify(red),
    );

    // Ein beendetes Meeting: angelegt wie sonst auch, dann über die Verwaltung beendet
    const ended = await env.createMeeting({ minutes: 30 });
    const endedResponse = await env.api('POST', `/api/admin/meetings/${ended.code}/end`);
    check('beendetes Meeting wird erklärt', endedResponse.ok && (await tryJoin(ended.code)) === 'Dieses Meeting ist beendet.', await message());
    await waitStatus('ended');
    const grey = await statusNow();
    check('ein beendetes Meeting zeigt einen grauen Punkt: „Dieses Meeting ist beendet."', grey.zustand === 'ended' && grey.text === 'Dieses Meeting ist beendet.' && grey.punkt === 'rgb(148, 163, 184)', JSON.stringify(grey));

    // Weniger als sechs Ziffern: es gibt nichts zu sagen, die Zeile verschwindet
    await page.type('#code-input', '123');
    await page.waitFor('document.getElementById("meeting-status").hidden', { label: 'ohne vollständige Zahl kein Zustand' });
    check('ohne vollständige Meeting-Zahl zeigt die Seite keinen Zustand', true);

    // Der Punkt wechselt von selbst: Dieses Meeting beginnt in wenigen Sekunden. Niemand
    // klickt, niemand lädt neu
    const now = Date.now();
    const soon = await env.createMeeting({ startsAt: new Date(now + 6 * 1000).toISOString(), endsAt: new Date(now + 15 * 60_000).toISOString() });
    await page.type('#code-input', soon.code);
    await waitStatus('scheduled');
    await page.waitFor(`document.getElementById('meeting-status').dataset.state === 'active'`, { label: 'der Punkt wird von selbst grün', timeout: 40_000 });
    const turned = await statusNow();
    check('der Punkt wechselt von selbst auf grün, sobald das Meeting beginnt', turned.text === 'Das Meeting ist geöffnet.' && turned.punkt === 'rgb(52, 211, 153)', JSON.stringify(turned));

    // ─── Zu viele verschiedene Zahlen ───
    // Die Abfrage des Zustands verrät, ob es zu einer Zahl ein Meeting gibt – wie ein
    // Beitrittsversuch. Damit sie kein schneller Weg ist, Zahlen zu raten, kommen von einer
    // Adresse in einer Minute nur sechs verschiedene durch. Dieselbe bleibt immer
    // abfragbar: Die Seite fragt sie ja alle 15 Sekunden.
    // Die Seite zählt hier ihre eigenen Anfragen: Erst wenn der Server zu einer Zahl
    // geantwortet hat, kommt die nächste. So hängt der Versuch nicht vom Tempo des Laufs ab
    await page.evaluate(`(() => {
        const echt = window.fetch.bind(window);
        window.__gefragt = [];
        window.fetch = async (adresse, einstellungen) => {
            const antwort = await echt(adresse, einstellungen);
            if (String(adresse).startsWith('/api/meetings/')) window.__gefragt.push({ zahl: String(adresse).slice(-6), status: antwort.status });
            return antwort;
        };
    })()`);
    const answers = (code) => page.evaluate(`window.__gefragt.filter((eintrag) => eintrag.zahl === ${JSON.stringify(code)}).map((eintrag) => eintrag.status)`);
    const askFor = async (code) => {
        const before = (await answers(code)).length;
        await page.type('#code-input', code);
        await page.waitFor(`window.__gefragt.filter((eintrag) => eintrag.zahl === ${JSON.stringify(code)}).length > ${before}`, { label: `Antwort des Servers zur Zahl ${code}` });
    };
    for (const [code, state] of [
        [active.code, 'active'],
        ['000000', 'unknown'],
        [later.code, 'scheduled'],
        [ended.code, 'ended'],
        [soon.code, 'active'],
        ['111111', 'unknown'],
    ]) {
        await askFor(code);
        await waitStatus(state);
    }
    // Die siebte: Der Server sagt dazu nichts. Die Zeile verschwindet, statt den Zustand der
    // sechsten neben der neuen Zahl stehen zu lassen
    await askFor('222222');
    await page.waitFor('document.getElementById("meeting-status").hidden', { label: 'bei der siebten Zahl in einer Minute kein Zustand' });
    const seventh = (await answers('222222')).at(-1);
    check('die siebte verschiedene Zahl in einer Minute beantwortet der Server mit 429, die Zeile verschwindet', seventh === 429, String(seventh));
    await sleep(700);
    check('auch nach einer Weile bleibt es dabei: kein Zustand zur siebten Zahl', await page.evaluate('document.getElementById("meeting-status").hidden'));
    // Der Beitritt hat sein eigenes Budget: Er sagt schlicht, dass es die Zahl nicht gibt
    await page.click('#join-button');
    await page.waitFor('!document.getElementById("join-message").hidden', { label: 'Hinweis' });
    check('der Beitritt ist von der Begrenzung nicht betroffen', (await message()) === 'Kein Meeting mit dieser Zahl gefunden.', await message());
    // Die schon gefragten Zahlen sagen ihren Zustand weiter
    await askFor(soon.code);
    await waitStatus('active');
    check('die schon gefragten Zahlen sagen ihren Zustand weiter', true);

    const statuses = await Promise.all(['/', '/123456', '/123456/', '/12345', '/1234567'].map((url) => fetch(`${env.internalUrl}${url}`).then((response) => response.status)));
    check('nur eine sechs- oder achtstellige Zahl in der Adresse öffnet die Seite', statuses.join() === '200,200,200,404,404', statuses.join());

    const health = await fetch(`${env.internalUrl}/api/health`).then((response) => response.json());
    check('die Zustandsprüfung antwortet', health.ok === true);

    // ─── Langsame Leitung ───
    // Am 13.12.2026 kam jemand über ein VPN nicht hinein: Die Leitung schaffte 2 bis 4 KB in
    // der Sekunde, die Programmdatei (654 KB) war nach einer Minute immer noch nicht da.
    // Ein Klick auf „Teilnehmen" schickte das Formular auf die alte Art ab, die Seite lud
    // sich neu, und der Download begann von vorn. Darum bleibt die Schaltfläche gesperrt,
    // und ein Hinweis steht da, bis das Programm läuft. Hier lädt die Seite mit 80 KB in
    // der Sekunde und ohne Zwischenspeicher neu: rund 8 Sekunden
    const slow = await t.open('Langsame Leitung', { url: `${env.baseUrl}/${active.code}` });
    await slow.page.connection.send('Network.enable');
    await slow.page.connection.send('Network.setCacheDisabled', { cacheDisabled: true });
    await slow.page.setNetwork({ download: 80_000 });
    // Neu laden, ohne das Laden abzuwarten: Die Prüfung sieht der Seite beim Laden zu
    await slow.page.connection.send('Page.navigate', { url: `${env.baseUrl}/${active.code}` });
    await slow.page.waitFor('document.readyState !== "complete" && !!document.getElementById("join-button")', { label: 'Seite beim Laden' });
    const early = await slow.page.evaluate(
        `({ gesperrt: document.getElementById('join-button').disabled, feldFrei: !document.getElementById('name-input').disabled, hinweis: document.getElementById('loading-hint')?.textContent ?? '' })`,
    );
    check(
        'solange das Programm lädt, bleibt „Teilnehmen" gesperrt, die Felder sind frei, und ein Hinweis sagt, dass die Seite lädt',
        early.gesperrt && early.feldFrei && /noch geladen/.test(early.hinweis),
        JSON.stringify(early),
    );
    // Enter im Namensfeld schickt das Formular nicht ab: Die Seite bleibt, was getippt wurde, bleibt
    await slow.page.type('#name-input', 'Langsam');
    await slow.page.evaluate(`window.__marke = 'steht noch'`);
    await slow.page.press('Enter');
    await sleep(800);
    const stayed = await slow.page.evaluate(`({ marke: window.__marke, adresse: location.search, name: document.getElementById('name-input').value })`);
    check('ein Druck auf Enter lädt die Seite nicht neu', stayed.marke === 'steht noch' && stayed.adresse === '', JSON.stringify(stayed));

    await slow.page.waitFor('document.readyState === "complete"', { label: 'Programm der Seite geladen', timeout: 40_000 });
    const late = await slow.page.evaluate(
        `({ frei: !document.getElementById('join-button').disabled, hinweisWeg: document.getElementById('loading-hint') === null, name: document.getElementById('name-input').value, code: document.getElementById('code-input').value })`,
    );
    check(
        'ist das Programm da, wird „Teilnehmen" frei, der Hinweis verschwindet, und das Getippte bleibt',
        late.frei && late.hinweisWeg && late.name === 'Langsam' && late.code === active.code,
        JSON.stringify(late),
    );
    await slow.page.setNetwork();
    await slow.page.connection.send('Network.setCacheDisabled', { cacheDisabled: false });
    await slow.page.click('#join-button');
    await slow.page.waitFor('!document.getElementById("room-view").hidden', { label: 'Beitritt nach langsamem Laden', timeout: 40_000 });
    check('nach dem langsamem Laden führt „Teilnehmen" ins Meeting', true);
    await t.close(slow);

    // Handy quer (390 px hoch): die Karte ist enger, damit „Teilnehmen" ohne Blättern im
    // Bild bleibt – auch, wenn ein Hinweis dazwischenkommt
    const flat = await t.open('Prüfer quer', { url: `${env.baseUrl}/000000`, phone: true });
    await flat.page.setViewport(844, 390, { phone: true });
    const buttonInView = () => flat.page.evaluate(`(() => { const r = document.getElementById('join-button').getBoundingClientRect(); return { unten: Math.round(r.bottom), fenster: innerHeight }; })()`);
    const plain = await buttonInView();
    check('Einstieg im Handy-Querformat: „Teilnehmen" ist ohne Blättern im Bild', plain.unten <= plain.fenster, JSON.stringify(plain));
    // Mit dem Zustand des Meetings: Die Zeile muss ins Bild passen. Dafür weicht der
    // Einleitungssatz (style.css)
    await flat.page.waitFor('!document.getElementById("meeting-status").hidden', { label: 'Zustand im Handy-Querformat' });
    const flatStatus = await flat.page.evaluate(`({ sichtbar: !document.getElementById('meeting-status').hidden, einleitung: getComputedStyle(document.querySelector('#join-form .lead')).display, imBild: document.getElementById('meeting-status').getBoundingClientRect().bottom <= innerHeight })`);
    const plainWithStatus = await buttonInView();
    check(
        'Einstieg im Handy-Querformat: der Zustand steht im Bild, der Einleitungssatz weicht, „Teilnehmen" bleibt im Bild',
        flatStatus.sichtbar && flatStatus.einleitung === 'none' && flatStatus.imBild && plainWithStatus.unten <= plainWithStatus.fenster,
        JSON.stringify({ flatStatus, plainWithStatus }),
    );
    await flat.page.type('#name-input', 'Prüfer');
    await flat.page.click('#join-button');
    await flat.page.waitFor('!document.getElementById("join-message").hidden', { label: 'Hinweis' });
    const withHint = await buttonInView();
    check('Einstieg im Handy-Querformat: auch mit Hinweis bleibt „Teilnehmen" im Bild', withHint.unten <= withHint.fenster, JSON.stringify(withHint));
    await t.close(flat);

    // ─── Sperre nach drei falschen Zahlen ───
    // Eingestellt in der Karte der Verwaltung, danach wieder aus: Die übrigen Gruppen
    // geben weitere falsche Zahlen ein
    const admin = await t.openAdmin();
    await admin.page.type('#login-user', 'admin');
    await admin.page.type('#login-pass', ADMIN_PASSWORD);
    await admin.page.click('#login-button');
    await admin.page.waitFor(`document.getElementById('lock-free').value === '3' && !document.getElementById('dashboard').hidden`, { label: 'Karte der Sperre geladen' });
    await admin.page.evaluate(`document.getElementById('lock-enabled').checked = true`);
    await admin.page.evaluate(`document.getElementById('lock-save').scrollIntoView({ block: 'end', behavior: 'instant' })`);
    await admin.page.type('#lock-first', '7');
    await admin.page.click('#lock-save');
    await admin.page.waitFor('!document.getElementById("lock-note").hidden', { label: 'Sperre gespeichert' });
    const stored = (await env.api('GET', '/api/admin/code-lock')).body.codeLock;
    check('die Sperre lässt sich in der Verwaltung einstellen', stored.enabled === true && stored.firstMinutes === 7 && stored.secondMinutes === 60, JSON.stringify(stored));
    await t.close(admin);

    const guesser = await t.open('Rater', { url: `${env.baseUrl}/` });
    await guesser.page.type('#name-input', 'Rater');
    const guess = async (code) => {
        await guesser.page.type('#code-input', code);
        await guesser.page.click('#join-button');
        await guesser.page.waitFor(`!document.getElementById('join-message').hidden && !document.getElementById('join-button').disabled`, { label: 'Antwort auf geratene Zahl' });
        return guesser.page.evaluate(`document.getElementById('join-message').textContent`);
    };
    const guesses = [];
    for (const code of ['90000001', '90000002', '90000003', '90000004']) guesses.push(await guess(code));
    check(
        'nach drei falschen Zahlen nennt die Einstiegsseite die Sperre mit der eingestellten Zeit',
        guesses.slice(0, 3).every((text) => text === 'Kein Meeting mit dieser Zahl gefunden.') && guesses[3] === 'Zu viele falsche Meeting-Zahlen. Bitte 7 Minuten warten.',
        JSON.stringify(guesses),
    );
    await t.close(guesser);
    await env.api('PUT', '/api/admin/code-lock', { enabled: false });
}

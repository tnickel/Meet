// Die Einstiegsseite: was Gäste sehen, bevor sie im Raum sind.

import { sleep } from './helfer.mjs';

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

    check('/<Zahl> füllt die Meeting-Zahl ein', (await page.evaluate(`document.getElementById('code-input').value`)) === active.code);
    check('die Einstiegsseite verlinkt die Verwaltung', (await page.evaluate(`document.querySelector('a[href="/admin"]')?.textContent`)) === 'Verwaltung');

    // Eingefügtes kommt oft mit Leerzeichen oder Text daher („483 921", „Zahl: 123456")
    const typed = async (text) => {
        await page.type('#code-input', text);
        return page.evaluate(`document.getElementById('code-input').value`);
    };
    check('eingefügte Zahl mit Leerzeichen bleibt vollständig', (await typed('483 921')) === '483921');
    check('eingefügte Zahl mit Text davor: nur die Zahl bleibt', (await typed('Zahl: 123456')) === '123456');
    check('von einer längeren Zahl bleiben nur sechs Ziffern', (await typed('ab12cd34567')) === '123456');

    await page.type('#code-input', active.code);
    await page.click('#join-button');
    await sleep(600);
    check(
        'ohne Namen kommt ein Hinweis, der Raum bleibt zu',
        (await message()) === 'Bitte Namen und die 6-stellige Meeting-Zahl eingeben.' && (await page.evaluate(`document.getElementById('room-view').hidden`)),
        await message(),
    );

    await page.type('#name-input', 'Prüfer');
    check('unbekannte Zahl wird erklärt', (await tryJoin('000000')) === 'Kein Meeting mit dieser Zahl gefunden.');

    const later = await env.createMeeting({ startsIn: 30, minutes: 30 });
    check('vor dem Beginn nennt es den Anfang', /^Das Meeting beginnt am .+Uhr\.$/.test(await tryJoin(later.code)), await message());

    // Ein beendetes Meeting: angelegt wie sonst auch, dann über die Verwaltung beendet
    const ended = await env.createMeeting({ minutes: 30 });
    const endedResponse = await env.api('POST', `/api/admin/meetings/${ended.code}/end`);
    check('beendetes Meeting wird erklärt', endedResponse.ok && (await tryJoin(ended.code)) === 'Dieses Meeting ist beendet.', await message());

    const statuses = await Promise.all(['/', '/123456', '/123456/', '/12345', '/1234567'].map((url) => fetch(`${env.internalUrl}${url}`).then((response) => response.status)));
    check('nur eine sechsstellige Zahl in der Adresse öffnet die Seite', statuses.join() === '200,200,200,404,404', statuses.join());

    const health = await fetch(`${env.internalUrl}/api/health`).then((response) => response.json());
    check('die Zustandsprüfung antwortet', health.ok === true);

    // Handy quer (390 px hoch): die Karte ist enger, damit „Teilnehmen" ohne Blättern im
    // Bild bleibt – auch, wenn ein Hinweis dazwischenkommt
    const flat = await t.open('Prüfer quer', { url: `${env.baseUrl}/000000`, phone: true });
    await flat.page.setViewport(844, 390, { phone: true });
    const buttonInView = () => flat.page.evaluate(`(() => { const r = document.getElementById('join-button').getBoundingClientRect(); return { unten: Math.round(r.bottom), fenster: innerHeight }; })()`);
    const plain = await buttonInView();
    check('Einstieg im Handy-Querformat: „Teilnehmen" ist ohne Blättern im Bild', plain.unten <= plain.fenster, JSON.stringify(plain));
    await flat.page.type('#name-input', 'Prüfer');
    await flat.page.click('#join-button');
    await flat.page.waitFor('!document.getElementById("join-message").hidden', { label: 'Hinweis' });
    const withHint = await buttonInView();
    check('Einstieg im Handy-Querformat: auch mit Hinweis bleibt „Teilnehmen" im Bild', withHint.unten <= withHint.fenster, JSON.stringify(withHint));
    await t.close(flat);
}

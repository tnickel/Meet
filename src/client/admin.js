import { request } from './api.js';
import { $, formatClock, formatDateTime, icon, toLocalInputValue } from './ui.js';
import { refreshDelay, sortMeetings, visibleMeetings, meetingPath, earlyVisitorsText, chatInfoText } from './admin-list.js';
import { createCopier } from './copy.js';

const MINUTE = 60_000;
const STATUS_LABELS = { active: 'läuft', scheduled: 'geplant', ended: 'beendet' };

const loginView = $('#login-view');
const loginForm = $('#login-form');
const loginMessage = $('#login-message');
const loginButton = $('#login-button');
const dashboard = $('#dashboard');
const createForm = $('#create-form');
// Das Häkchen „Permanentes Meeting" und die Felder, die es überflüssig macht
const permanentBox = $('#meeting-permanent');
const windowFields = $('#meeting-window');
const createMessage = $('#create-message');
const createButton = $('#create-button');
const createResult = $('#create-result');
const resultCode = $('#result-code');
const resultTime = $('#result-time');
const resultLink = $('#result-link');
const openButton = $('#open-button');
const copyButton = $('#copy-button');
const listMessage = $('#list-message');
const rows = $('#meeting-rows');
const emptyNote = $('#meetings-empty');
// Der Schalter für beendete Meetings in der Liste
const hideEnded = $('#hide-ended');
// Das Fenster „Zeitraum ändern"
const windowDialog = $('#window-dialog');
const windowStart = $('#window-start');
const windowEnd = $('#window-end');
const windowHinweis = $('#window-hinweis');
const windowMessage = $('#window-message');
const windowSave = $('#window-save');
// Die Karte „Sirene"
const sirenForm = $('#siren-form');
const sirenMessage = $('#siren-message');
const sirenNote = $('#siren-note');
const sirenSave = $('#siren-save');
const sirenTest = $('#siren-test');
// Die Karte „Schutz vor Durchprobieren"
const lockForm = $('#lock-form');
const lockMessage = $('#lock-message');
const lockNote = $('#lock-note');
const lockSave = $('#lock-save');

let currentLink = '';
let maxParticipants = 0;
let refreshTimer = null;
let lastMeetings = [];

// Setzt die Icons in den Schaltflächen, die im HTML stehen
for (const element of document.querySelectorAll('[data-icon]')) {
    element.innerHTML = icon(element.dataset.icon);
}

init();

async function init() {
    // Anfangszeitraum des Formulars: ab jetzt (auf die Minute gerundet, damit das
    // Meeting sofort läuft), eine Stunde
    const start = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);
    $('#meeting-start').value = toLocalInputValue(start);
    $('#meeting-end').value = toLocalInputValue(new Date(start.getTime() + 60 * MINUTE));

    showDashboard((await request('GET', '/api/admin/session')).ok);
    showVersion();
}

// Die Version des laufenden Programms steht auf der Anmeldung und im Dashboard: die Nummer
// aus package.json und, auf dem Server, der Stand (Nummer des Commits). Beides nennt die
// Zustandsprüfung, die ohne Anmeldung geht. Antwortet sie nicht, bleibt die Stelle leer
async function showVersion() {
    const response = await request('GET', '/api/health');
    if (!response.ok || !response.data?.version) return;
    const { version, build } = response.data;
    for (const element of document.querySelectorAll('.version-note')) element.textContent = `Meet ${version}${build ? ` · Stand ${build}` : ''}`;
}

// Zeigt entweder das Dashboard oder das Anmeldeformular
function showDashboard(signedIn) {
    dashboard.hidden = !signedIn;
    loginView.hidden = signedIn;
    if (!signedIn) {
        clearTimeout(refreshTimer);
        // „Anmelden" ist seit der letzten Anmeldung in dieser Seite abgeschaltet (das
        // Formular schaltet es gegen Doppelklicks ab und lässt es nach Erfolg so, weil
        // das Formular dann unsichtbar ist). Für den nächsten Versuch ist es wieder frei –
        // sonst nähme das Formular nach „Abmelden" oder nach einer abgelaufenen Anmeldung
        // weder Klick noch Enter an
        loginButton.disabled = false;
        $('#login-user').focus();
        return;
    }
    loadMeetings();
    loadSiren();
    loadCodeLock();
}

function setText(element, message) {
    element.textContent = message || '';
    element.hidden = !message;
}

// ─── Anmeldung ──────────────────────────────────────────────────────────────

let waitTimer = null;

// Nach zu vielen Fehlversuchen verlangt der Server eine Wartezeit: Die Schaltfläche
// bleibt gesperrt, bis sie um ist, und sagt die ganze Zeit, wie lange noch
function holdLogin(seconds) {
    clearInterval(waitTimer);
    const until = Date.now() + seconds * 1000;
    loginButton.disabled = true;
    const tick = () => {
        const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
        loginButton.textContent = left >= 60 ? `Noch ${Math.ceil(left / 60)} min warten` : left > 0 ? `Noch ${left} s warten` : 'Anmelden';
        if (left === 0) {
            clearInterval(waitTimer);
            loginButton.disabled = false;
        }
    };
    tick();
    waitTimer = setInterval(tick, 250);
}

loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { username: $('#login-user').value.trim(), password: $('#login-pass').value };
    loginButton.disabled = true;
    setText(loginMessage, null);

    const response = await request('POST', '/api/admin/login', body);
    if (!response.ok) {
        let reason = 'Benutzername oder Passwort ist falsch.';
        if (response.status === 0) reason = 'Der Server ist nicht erreichbar. Bitte erneut versuchen.';
        else if (response.status === 429) reason = response.data?.error || 'Zu viele Fehlversuche. Bitte kurz warten.';
        // Jede andere Antwort (etwa eine Fehlerseite von nginx) sagt nichts über das Passwort
        else if (response.status !== 401) reason = 'Die Anmeldung klappt gerade nicht. Bitte später erneut versuchen.';
        // Der Server nennt die Wartezeit: zeigen, statt einen weiteren Versuch zuzulassen,
        // der sie nur verlängern würde
        const retryAfterSec = Number(response.data?.retryAfterSec);
        if (Number.isInteger(retryAfterSec) && retryAfterSec > 0) holdLogin(retryAfterSec);
        else loginButton.disabled = false;
        return setText(loginMessage, reason);
    }

    $('#login-pass').value = '';
    showDashboard(true);
});

$('#logout-button').addEventListener('click', async () => {
    await request('POST', '/api/admin/logout');
    showDashboard(false);
});

// ─── Meeting anlegen ────────────────────────────────────────────────────────

// Wandelt die Eingabe von <input type="datetime-local"> in eine UTC-Angabe
const toIso = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};

// Ein permanentes Meeting hat keinen Zeitraum: Von und Bis verschwinden. Abgeschaltet
// prüft der Browser sie beim Absenden auch nicht
function syncPermanent() {
    windowFields.hidden = permanentBox.checked;
    for (const input of windowFields.querySelectorAll('input')) input.disabled = permanentBox.checked;
}
permanentBox.addEventListener('change', syncPermanent);
// Nach dem Neuladen setzen manche Browser das Häkchen von selbst wieder
syncPermanent();

createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = {
        title: $('#meeting-title').value,
        ...(permanentBox.checked
            ? { permanent: true }
            : { startsAt: toIso($('#meeting-start').value), endsAt: toIso($('#meeting-end').value) }),
    };
    createButton.disabled = true;
    setText(createMessage, null);

    const response = await request('POST', '/api/admin/meetings', body);
    createButton.disabled = false;
    if (!response.ok) {
        const reason = response.data?.error || 'Das Meeting konnte nicht angelegt werden.';
        return setText(createMessage, reason);
    }

    const meeting = response.data.meeting;
    currentLink = meeting.url;
    resultCode.textContent = meeting.code;
    resultCode.classList.toggle('code-long', meeting.code.length > 6);
    resultTime.textContent = meeting.permanent ? 'permanent, läuft nicht ab' : `${formatDateTime(meeting.startsAt)} bis ${formatDateTime(meeting.endsAt)}`;
    resultLink.textContent = meeting.url;
    // Die Adresse und „Meeting öffnen" führen zur Einstiegsseite dieser Zahl. Beide öffnen
    // sie in einem neuen Tab, die Verwaltung bleibt offen
    const target = meetingPath(meeting.code);
    setTarget(resultLink, target);
    setTarget(openButton, target);
    // „Meeting öffnen" ohne gültiges Ziel hätte keine Wirkung: dann bleibt es verborgen
    openButton.hidden = !target;
    createResult.hidden = false;
    loadMeetings();
});

// Setzt das Ziel eines Links, der ein Meeting öffnet. Ohne gültiges Ziel bleibt es kein
// Link: lieber keiner als einer zur falschen Stelle
function setTarget(link, target) {
    if (target) link.href = target;
    else link.removeAttribute('href');
}

// Die laufende Bestätigung je Schaltfläche, damit ein zweiter Klick sie nicht überdauert,
// verwaltet der gemeinsame Kopierer (copy.js)
const copy = createCopier();

copyButton.addEventListener('click', () =>
    copy(copyButton, currentLink, () =>
        setText(createMessage, 'Das Kopieren wird vom Browser nicht unterstützt. Bitte den Link oben markieren und kopieren.'),
    ),
);

// ─── Meeting-Liste ──────────────────────────────────────────────────────────

// Ein Hinweis, den der nächste erfolgreiche Ladelauf einmal unter die Liste schreibt
// (etwa nach dem Ändern eines Zeitraums)
let nextNote = '';

async function loadMeetings() {
    const response = await request('GET', '/api/admin/meetings');
    // Die Sitzung ist abgelaufen
    if (response.status === 401) return showDashboard(false);
    // Inzwischen abgemeldet: keinen Timer neu starten, er würde die Anmeldung stören
    if (dashboard.hidden) return;
    if (!response.ok) {
        setText(listMessage, 'Die Liste konnte nicht geladen werden. Es wird erneut versucht.');
        return scheduleRefresh();
    }

    // Ein Hinweis, der nach dem Ändern eines Zeitraums warten durfte, bis die Liste neu lädt
    setText(listMessage, nextNote);
    nextNote = '';
    maxParticipants = response.data.maxParticipants;
    lastMeetings = response.data.meetings;
    renderMeetings(lastMeetings);
    scheduleRefresh();
}

async function endMeeting(meeting) {
    const question = meeting.permanent
        ? `Permanentes Meeting ${meeting.code} endgültig beenden? Alle Teilnehmer werden getrennt, die Zahl gilt danach nicht mehr, und der Chat wird gelöscht.`
        : `Meeting ${meeting.code} wirklich beenden? Alle Teilnehmer werden getrennt.`;
    const sure = window.confirm(question);
    if (!sure) return;

    const response = await request('POST', `/api/admin/meetings/${meeting.code}/end`);
    if (!response.ok && response.status !== 401) {
        setText(listMessage, 'Das Meeting konnte nicht beendet werden. Bitte erneut versuchen.');
    }
    loadMeetings();
}

function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(loadMeetings, refreshDelay(lastMeetings));
}

function renderMeetings(meetings) {
    // Beendete stehen nur in der Liste, wenn das Häkchen sie verlangt
    const { shown, hidden } = visibleMeetings(meetings, { hideEnded: hideEnded.checked });
    rows.replaceChildren(...sortMeetings(shown).map(renderRow));
    const note = !meetings.length
        ? 'Noch keine Meetings angelegt.'
        : hidden === 1
          ? '1 beendetes Meeting ist ausgeblendet.'
          : hidden
            ? `${hidden} beendete Meetings sind ausgeblendet.`
            : '';
    emptyNote.textContent = note;
    emptyNote.hidden = !note;
}

hideEnded.addEventListener('change', () => renderMeetings(lastMeetings));

// ─── Zeitraum ändern ────────────────────────────────────────────────────────

// Das Meeting, dessen Zeitraum im Fenster geändert wird
let editing = null;

function openWindowDialog(meeting) {
    editing = meeting;
    // Ein laufendes Meeting hat längst begonnen: Sein Anfang steht fest
    windowStart.disabled = meeting.status === 'active';
    windowStart.value = toLocalInputValue(new Date(meeting.startsAt));
    windowEnd.value = toLocalInputValue(new Date(meeting.endsAt));
    windowHinweis.textContent = {
        active: 'Das Meeting läuft. Das Ende lässt sich verschieben. Ist dann noch jemand drin, läuft es weiter.',
        ended: 'Die Zeit ist abgelaufen. Mit einem neuen Zeitraum wird das Meeting wieder geöffnet.',
    }[meeting.status] ?? 'Das Meeting beginnt zu dem neuen Zeitpunkt.';
    setText(windowMessage, null);
    windowDialog.showModal();
}

$('#window-close').addEventListener('click', () => windowDialog.close());
$('#window-cancel').addEventListener('click', () => windowDialog.close());

windowDialog.addEventListener('close', () => {
    editing = null;
});

windowDialog.querySelector('#window-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!editing) return;
    const code = editing.code;
    // Was nicht zu ändern ist (der Anfang eines laufenden Meetings), bleibt unverändert
    const body = { endsAt: toIso(windowEnd.value) };
    if (!windowStart.disabled) body.startsAt = toIso(windowStart.value);

    windowSave.disabled = true;
    setText(windowMessage, null);
    const response = await request('PATCH', `/api/admin/meetings/${code}`, body);
    windowSave.disabled = false;

    // Die Sitzung ist abgelaufen
    if (response.status === 401) {
        windowDialog.close();
        return showDashboard(false);
    }
    if (!response.ok) {
        return setText(windowMessage, response.data?.error || 'Der Zeitraum konnte nicht geändert werden.');
    }
    windowDialog.close();
    // Die Leute im Raum sollten das neue Ende sofort sehen. Sagt der Server, dass es nicht
    // ankam, steht es nach dem Neuladen unter der Liste: Der nächste Beitritt liest es nach
    if (response.data.informed === false) {
        nextNote = 'Der Zeitraum ist geändert. Die Personen im Raum erfahren das neue Ende erst beim nächsten Beitritt.';
    }
    loadMeetings();
});

// Die Meeting-Zahl und daneben das Symbol, das den Link kopiert. Die Zahl ist ein Link:
// Er öffnet die Einstiegsseite des Meetings in einem neuen Tab, so kommt man mit einem
// Klick selbst hinein. Sein Ziel entsteht aus der Zahl (meetingPath), nie aus einer
// Adresse in der Antwort des Servers
function cellCode(meeting, copyButton) {
    const row = document.createElement('div');
    row.className = 'row-code';
    const number = document.createElement('a');
    number.className = 'table-secondary code code-link';
    number.textContent = meeting.code;
    number.href = meetingPath(meeting.code);
    number.target = '_blank';
    number.rel = 'noopener';
    number.title = `Meeting ${meeting.code} öffnen`;
    row.append(number, copyButton);
    return row;
}

function renderRow(meeting) {
    const cell = (...children) => {
        const element = document.createElement('td');
        element.append(...children);
        return element;
    };
    const text = (tagName, className, value) => {
        const element = document.createElement(tagName);
        if (className) element.className = className;
        element.textContent = value;
        return element;
    };

    // Zum Einladen liegt der Link bei jedem laufenden und geplanten Meeting als Kopier-Symbol
    // neben der Zahl; die Zahl selbst öffnet das Meeting (cellCode). Ein beendetes Meeting
    // oder eines ohne gültige Zahl zeigt die Zahl als Text
    const linkable = meeting.status !== 'ended' && Boolean(meetingPath(meeting.code));
    const copyRow = text('button', 'btn btn-secondary btn-small row-copy', '');
    copyRow.type = 'button';
    copyRow.title = 'Link kopieren';
    copyRow.setAttribute('aria-label', 'Link kopieren');
    copyRow.innerHTML = icon('copy');
    copyRow.addEventListener('click', () =>
        copy(copyRow, meeting.url, () => setText(listMessage, `Das Kopieren wird vom Browser nicht unterstützt. Der Link lautet: ${meeting.url}`)),
    );

    // Wer schon vor dem Anfang versucht hat beizutreten, steht unter der Zahl
    // (earlyVisitorsText): So sieht die Verwaltung, wer gewartet hat, auch wenn das
    // Meeting inzwischen läuft oder schon vorbei ist. Titel und Zahl haben dafür einen
    // gemeinsamen Kasten: Am Handy werden die beiden Zeilen des Blocks getrennt
    // voneinander platziert (style.css)
    const waited = earlyVisitorsText(meeting);
    // Darunter, ob im Chat eines permanenten Meetings etwas steht
    const chat = chatInfoText(meeting);
    const head = document.createElement('div');
    head.append(text('strong', '', meeting.title || 'Ohne Titel'), linkable ? cellCode(meeting, copyRow) : text('span', 'table-secondary code', meeting.code));
    const what = cell(head, ...[waited, chat].filter(Boolean).map((line) => text('span', 'early-visitors', line)));

    // Zeitraum in der Ortszeit des Browsers. Datum und Uhrzeit bleiben mit geschützten
    // Leerzeichen je beisammen, damit die Zelle nur an der Stelle vor „bis" umbricht
    // Ein permanentes Meeting hat keinen Zeitraum
    const start = new Date(meeting.startsAt);
    const end = new Date(meeting.endsAt);
    const glued = (text) => text.replace(/ /g, '\u00A0');
    const range = meeting.permanent
        ? 'Permanent'
        : start.toDateString() === end.toDateString()
          ? `${glued(formatDateTime(meeting.startsAt))} bis ${glued(`${formatClock(end)} Uhr`)}`
          : `${glued(formatDateTime(meeting.startsAt))} bis ${glued(formatDateTime(meeting.endsAt))}`;

    const action = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    // Den Zeitraum lässt sich ändern, solange die Verwaltung das Meeting nicht selbst
    // beendet hat. Ein abgelaufenes lässt sich so wieder öffnen
    if (!meeting.endedAt && !meeting.permanent) {
        const windowButton = text('button', 'btn btn-secondary btn-small', 'Zeitraum');
        windowButton.type = 'button';
        windowButton.title = 'Zeitraum ändern';
        windowButton.addEventListener('click', () => openWindowDialog(meeting));
        actions.append(windowButton);
    }
    if (meeting.status !== 'ended') {
        const endButton = text('button', 'btn btn-danger btn-small', 'Beenden');
        endButton.type = 'button';
        endButton.addEventListener('click', () => endMeeting(meeting));
        actions.append(endButton);
    }
    action.append(actions);

    const row = document.createElement('tr');
    row.className = `status-${meeting.status}`;
    row.append(
        what,
        // Über der Zeit: Es läuft nur noch, weil jemand drin ist
        cell(text('span', '', range), ...(meeting.overtime && meeting.status === 'active' ? [text('span', 'table-secondary', 'Zeit um, läuft weiter')] : [])),
        cell(text('span', `badge badge-${meeting.status}`, STATUS_LABELS[meeting.status] || meeting.status)),
        cell(text('span', '', meeting.status === 'active' ? `${meeting.participants} / ${maxParticipants}` : '–')),
        action,
    );
    return row;
}

// ─── Sirene (Homey) ─────────────────────────────────────────────────────────

// Die Werte des Formulars, so wie der Server sie erwartet
function sirenValues() {
    return {
        enabled: $('#siren-enabled').checked,
        homeyId: $('#siren-homey-id').value,
        event: $('#siren-event').value,
        tag: $('#siren-tag').value,
        repeat: $('#siren-repeat').value,
        cooldownSeconds: $('#siren-cooldown').value,
    };
}

// Trägt die gespeicherten Werte ins Formular ein
function showSiren(siren) {
    $('#siren-enabled').checked = siren.enabled;
    $('#siren-homey-id').value = siren.homeyId;
    $('#siren-event').value = siren.event;
    $('#siren-tag').value = siren.tag;
    $('#siren-repeat').value = String(siren.repeat);
    $('#siren-cooldown').value = String(siren.cooldownSeconds);
}

async function loadSiren() {
    const response = await request('GET', '/api/admin/siren');
    if (response.status === 401) return showDashboard(false);
    if (!response.ok) return setText(sirenMessage, 'Die Einstellungen der Sirene konnten nicht geladen werden.');
    setText(sirenMessage, null);
    showSiren(response.data.siren);
}

sirenForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    sirenSave.disabled = true;
    setText(sirenMessage, null);
    setText(sirenNote, null);
    const response = await request('PUT', '/api/admin/siren', sirenValues());
    sirenSave.disabled = false;
    if (response.status === 401) return showDashboard(false);
    if (!response.ok) return setText(sirenMessage, response.data?.error || 'Die Einstellungen konnten nicht gespeichert werden.');
    showSiren(response.data.siren);
    setText(sirenNote, response.data.siren.enabled ? 'Gespeichert: Die Sirene ist eingeschaltet.' : 'Gespeichert: Die Sirene ist ausgeschaltet.');
});

// Probeton mit den Werten, die gerade im Formular stehen (auch ungespeichert)
sirenTest.addEventListener('click', async () => {
    sirenTest.disabled = true;
    setText(sirenMessage, null);
    setText(sirenNote, null);
    const response = await request('POST', '/api/admin/siren/test', sirenValues());
    sirenTest.disabled = false;
    if (response.status === 401) return showDashboard(false);
    if (!response.ok) return setText(sirenMessage, response.data?.error || 'Der Probeton ließ sich nicht senden.');
    setText(sirenNote, 'Probeton gesendet.');
});

// ─── Schutz vor Durchprobieren der Meeting-Zahlen ───────────────────────────

// Trägt die gespeicherten Werte ins Formular ein
function showCodeLock(codeLock) {
    $('#lock-enabled').checked = codeLock.enabled;
    $('#lock-free').value = String(codeLock.free);
    $('#lock-first').value = String(codeLock.firstMinutes);
    $('#lock-second').value = String(codeLock.secondMinutes);
    $('#lock-long').value = String(codeLock.longHours);
    $('#lock-memory').value = String(codeLock.memoryHours);
}

async function loadCodeLock() {
    const response = await request('GET', '/api/admin/code-lock');
    if (response.status === 401) return showDashboard(false);
    if (!response.ok) return setText(lockMessage, 'Die Einstellungen der Sperre konnten nicht geladen werden.');
    setText(lockMessage, null);
    showCodeLock(response.data.codeLock);
}

lockForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    lockSave.disabled = true;
    setText(lockMessage, null);
    setText(lockNote, null);
    const response = await request('PUT', '/api/admin/code-lock', {
        enabled: $('#lock-enabled').checked,
        free: $('#lock-free').value,
        firstMinutes: $('#lock-first').value,
        secondMinutes: $('#lock-second').value,
        longHours: $('#lock-long').value,
        memoryHours: $('#lock-memory').value,
    });
    lockSave.disabled = false;
    if (response.status === 401) return showDashboard(false);
    if (!response.ok) return setText(lockMessage, response.data?.error || 'Die Einstellungen konnten nicht gespeichert werden.');
    showCodeLock(response.data.codeLock);
    setText(lockNote, response.data.codeLock.enabled ? 'Gespeichert: Die Sperre ist eingeschaltet.' : 'Gespeichert: Die Sperre ist ausgeschaltet, alle Sperren sind aufgehoben.');
});

import { request } from './api.js';
import { $, formatClock, formatDateTime, icon, toLocalInputValue } from './ui.js';
import { refreshDelay, sortMeetings } from './admin-list.js';

const MINUTE = 60_000;
const STATUS_LABELS = { active: 'läuft', scheduled: 'geplant', ended: 'beendet' };

const loginView = $('#login-view');
const loginForm = $('#login-form');
const loginMessage = $('#login-message');
const loginButton = $('#login-button');
const dashboard = $('#dashboard');
const createForm = $('#create-form');
const createMessage = $('#create-message');
const createButton = $('#create-button');
const createResult = $('#create-result');
const resultCode = $('#result-code');
const resultTime = $('#result-time');
const resultLink = $('#result-link');
const copyButton = $('#copy-button');
const listMessage = $('#list-message');
const rows = $('#meeting-rows');
const emptyNote = $('#meetings-empty');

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
}

// Zeigt entweder das Dashboard oder das Anmeldeformular
function showDashboard(signedIn) {
    dashboard.hidden = !signedIn;
    loginView.hidden = signedIn;
    if (!signedIn) {
        clearTimeout(refreshTimer);
        $('#login-user').focus();
        return;
    }
    loadMeetings();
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

createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = {
        title: $('#meeting-title').value,
        startsAt: toIso($('#meeting-start').value),
        endsAt: toIso($('#meeting-end').value),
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
    resultTime.textContent = `${formatDateTime(meeting.startsAt)} bis ${formatDateTime(meeting.endsAt)}`;
    resultLink.textContent = meeting.url;
    createResult.hidden = false;
    loadMeetings();
});

// Die laufende Bestätigung je Schaltfläche, damit ein zweiter Klick sie nicht
// überdauert
const confirmations = new WeakMap();

// Kopiert den Link und bestätigt es zwei Sekunden lang an der Schaltfläche, die ihn
// kopiert hat. Klappt das Kopieren nicht (etwa ohne HTTPS), ruft es fail auf
async function copyWithFeedback(button, link, fail) {
    try {
        await navigator.clipboard.writeText(link);
    } catch {
        return fail();
    }
    clearTimeout(confirmations.get(button));
    const before = button.innerHTML;
    const title = button.title;
    button.innerHTML = before.replace(icon('copy'), icon('check')).replace('Link kopieren', 'Link kopiert');
    button.title = title.replace('Link kopieren', 'Link kopiert');
    confirmations.set(
        button,
        setTimeout(() => {
            button.innerHTML = before;
            button.title = title;
        }, 2000),
    );
}

copyButton.addEventListener('click', () =>
    copyWithFeedback(copyButton, currentLink, () =>
        setText(createMessage, 'Das Kopieren wird vom Browser nicht unterstützt. Bitte den Link oben markieren und kopieren.'),
    ),
);

// ─── Meeting-Liste ──────────────────────────────────────────────────────────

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

    setText(listMessage, null);
    maxParticipants = response.data.maxParticipants;
    lastMeetings = response.data.meetings;
    renderMeetings(lastMeetings);
    scheduleRefresh();
}

async function endMeeting(meeting) {
    const sure = window.confirm(`Meeting ${meeting.code} wirklich beenden? Alle Teilnehmer werden getrennt.`);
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
    rows.replaceChildren();
    emptyNote.hidden = meetings.length > 0;
    for (const meeting of sortMeetings(meetings)) rows.append(renderRow(meeting));
}

// Die Meeting-Zahl und daneben das Symbol, das den Link kopiert
function cellCode(code, copyButton) {
    const row = document.createElement('div');
    row.className = 'row-code';
    const number = document.createElement('span');
    number.className = 'table-secondary code';
    number.textContent = code;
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

    // Der Link steht nur beim Anlegen im Ergebnis. Zum späteren Einladen liegt er bei
    // jedem laufenden und geplanten Meeting als Kopier-Symbol neben der Zahl
    const copyRow = text('button', 'btn btn-secondary btn-small row-copy', '');
    copyRow.type = 'button';
    copyRow.title = 'Link kopieren';
    copyRow.setAttribute('aria-label', 'Link kopieren');
    copyRow.innerHTML = icon('copy');
    copyRow.addEventListener('click', () =>
        copyWithFeedback(copyRow, meeting.url, () => setText(listMessage, `Das Kopieren wird vom Browser nicht unterstützt. Der Link lautet: ${meeting.url}`)),
    );

    const what = cell(
        text('strong', '', meeting.title || 'Ohne Titel'),
        meeting.status === 'ended' ? text('span', 'table-secondary code', meeting.code) : cellCode(meeting.code, copyRow),
    );

    // Zeitraum in der Ortszeit des Browsers. Datum und Uhrzeit bleiben mit geschützten
    // Leerzeichen je beisammen, damit die Zelle nur an der Stelle vor „bis" umbricht
    const start = new Date(meeting.startsAt);
    const end = new Date(meeting.endsAt);
    const glued = (text) => text.replace(/ /g, '\u00A0');
    const range =
        start.toDateString() === end.toDateString()
            ? `${glued(formatDateTime(meeting.startsAt))} bis ${glued(`${formatClock(end)} Uhr`)}`
            : `${glued(formatDateTime(meeting.startsAt))} bis ${glued(formatDateTime(meeting.endsAt))}`;

    const action = document.createElement('td');
    if (meeting.status !== 'ended') {
        const endButton = text('button', 'btn btn-danger btn-small', 'Beenden');
        endButton.type = 'button';
        endButton.addEventListener('click', () => endMeeting(meeting));
        action.append(endButton);
    }

    const row = document.createElement('tr');
    row.className = `status-${meeting.status}`;
    row.append(
        what,
        cell(text('span', '', range)),
        cell(text('span', `badge badge-${meeting.status}`, STATUS_LABELS[meeting.status] || meeting.status)),
        cell(text('span', '', meeting.status === 'active' ? `${meeting.participants} / ${maxParticipants}` : '–')),
        action,
    );
    return row;
}

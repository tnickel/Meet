import crypto from 'node:crypto';
import { limits } from './config.js';

// Meetings mit Zeitraum haben 6 Stellen, permanente 8: Sie sind immer offen, ihre Zahl
// soll sich deshalb schwerer erraten lassen
export const CODE_DIGITS = 6;
export const PERMANENT_CODE_DIGITS = 8;
export const CODE_PATTERN = /^(?:\d{6}|\d{8})$/;

// Entfernt Steuerzeichen, unsichtbare Trennzeichen und Richtungswechsel aus einem Text
const stripControlChars = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '');

// 'scheduled' | 'active' | 'ended' – manuell beendete Meetings bleiben beendet.
// Ein permanentes Meeting (permanent) hat kein Ende. Eines, dessen Zeit um ist, läuft
// weiter, solange noch jemand drin ist: Das hält der Scheduler im Feld overtime fest
export function statusOf(meeting, now = Date.now()) {
    if (meeting.endedAt) return 'ended';
    if (now < Date.parse(meeting.startsAt)) return 'scheduled';
    if (meeting.permanent || meeting.overtime) return 'active';
    if (now < Date.parse(meeting.endsAt)) return 'active';
    return 'ended';
}

// Liefert eine noch nicht vergebene Meeting-Zahl mit der verlangten Zahl von Stellen
export function generateCode(isTaken, randomInt = crypto.randomInt, digits = CODE_DIGITS) {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
        const code = String(randomInt(10 ** (digits - 1), 10 ** digits));
        if (!isTaken(code)) return code;
    }
    throw new Error('Keine freie Meeting-Zahl gefunden.');
}

// Säubert den eingegebenen Namen. Liefert null, wenn nichts Brauchbares übrig bleibt.
export function normalizeName(raw, maxLength = limits.nameMaxLength) {
    if (typeof raw !== 'string') return null;
    const collapsed = stripControlChars(raw).replace(/\s+/g, ' ').trim();
    // Nach Zeichen statt nach UTF-16-Einheiten kürzen, damit kein Emoji zerfällt
    const name = [...collapsed].slice(0, maxLength).join('').trim();
    return name.length > 0 ? name : null;
}

export function normalizeTitle(raw, maxLength = limits.titleMaxLength) {
    if (typeof raw !== 'string') return '';
    return [...stripControlChars(raw).replace(/\s+/g, ' ').trim()].slice(0, maxLength).join('').trim();
}

// Säubert den Text einer Chatnachricht. Anders als bei Namen bleiben die unsichtbaren
// Verbinder stehen, aus denen manche Emojis bestehen
export function normalizeChatText(raw, maxLength = limits.chatTextMaxLength) {
    if (typeof raw !== 'string') return '';
    const text = raw.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
    return [...text].slice(0, maxLength).join('').trim();
}

// Prüft den Zeitraum eines neuen Meetings. Liefert die gefundenen Fehlermeldungen.
// Zeitangabe mit Zeitzone (Z oder +01:00). Ohne Zone wäre sie von der Ortszeit des
// Servers abhängig, und der läuft auf dem Server in einer anderen als im Browser.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function validateWindow({ startsAt, endsAt }, now = Date.now()) {
    if (typeof startsAt !== 'string' || typeof endsAt !== 'string') {
        return ['Bitte Anfang und Ende des Meetings angeben.'];
    }
    const start = Date.parse(startsAt);
    const end = Date.parse(endsAt);
    if (!INSTANT.test(startsAt) || !INSTANT.test(endsAt) || Number.isNaN(start) || Number.isNaN(end)) {
        return ['Bitte Anfang und Ende des Meetings angeben.'];
    }

    const errors = [];
    const minutes = (end - start) / 60_000;
    if (start >= end) errors.push('Das Ende muss nach dem Anfang liegen.');
    else if (minutes < limits.meetingMinMinutes) {
        errors.push(`Ein Meeting dauert mindestens ${limits.meetingMinMinutes} Minuten.`);
    } else if (minutes > limits.meetingMaxMinutes) {
        errors.push(`Ein Meeting dauert höchstens ${limits.meetingMaxMinutes / 60} Stunden.`);
    }
    if (end <= now) errors.push('Das Ende muss in der Zukunft liegen.');
    return errors;
}

// Prüft einen geänderten Zeitraum. Was fehlt, behält seinen bisherigen Wert. Liefert die
// gefundenen Fehlermeldungen. Ein laufendes Meeting lässt sich nicht auf später
// verlegen: Die Leute sitzen schon darin; verlängern oder früher enden geht.
export function validateWindowChange(meeting, { startsAt, endsAt } = {}, now = Date.now()) {
    const given = [startsAt, endsAt].filter((value) => value !== undefined);
    if (!given.length) return ['Bitte Anfang oder Ende des Meetings angeben.'];
    if (given.some((value) => typeof value !== 'string')) return ['Bitte Anfang und Ende des Meetings angeben.'];

    if (statusOf(meeting, now) === 'active' && startsAt !== undefined && Date.parse(startsAt) > now) {
        return ['Ein laufendes Meeting lässt sich nicht auf später verlegen. Es lässt sich verlängern oder früher enden.'];
    }
    return validateWindow({ startsAt: startsAt ?? meeting.startsAt, endsAt: endsAt ?? meeting.endsAt }, now);
}

// Wie viele Namen je Meeting festgehalten werden; weitere Versuche zählt es nur noch
export const EARLY_VISITOR_LIMIT = 10;

// Ein Eintrag ohne lesbare Uhrzeit ließe sich in der Verwaltung nicht zeigen
const isVisit = (visit) => Boolean(visit) && typeof visit.name === 'string' && Number.isFinite(Date.parse(visit.firstAt));

// Hält fest, dass jemand vor dem Anfang des Meetings versucht hat beizutreten: Die
// Verwaltung will später sehen können, wer schon gewartet hat. Je Name stehen wann erstmals
// und wann zuletzt und wie oft, dazu die Zahl aller Versuche (earlyTotal). Liefert ein
// neues Meeting. Beschädigte Einträge in alten Datensätzen stören nicht
export function recordEarlyVisit(meeting, { name, at } = {}) {
    if (typeof name !== 'string' || !name) return meeting;
    const moment = new Date(at ?? Date.now()).toISOString();
    const visits = (Array.isArray(meeting.early) ? meeting.early : [])
        .filter(isVisit)
        .map((visit) => {
            const firstAt = new Date(visit.firstAt).toISOString();
            return {
                name: visit.name,
                firstAt,
                lastAt: Number.isFinite(Date.parse(visit.lastAt)) ? new Date(visit.lastAt).toISOString() : firstAt,
                attempts: Number.isInteger(visit.attempts) && visit.attempts > 0 ? visit.attempts : 1,
            };
        });
    const known = visits.find((visit) => visit.name === name);
    if (known) {
        known.lastAt = moment;
        known.attempts += 1;
    } else if (visits.length < EARLY_VISITOR_LIMIT) {
        visits.push({ name, firstAt: moment, lastAt: moment, attempts: 1 });
    }
    return { ...meeting, early: visits, earlyTotal: (Number(meeting.earlyTotal) || 0) + 1 };
}

// Vom gespeicherten Chat bekommt die Verwaltung nur, wie viele Nachrichten es sind und von
// wem und wann die letzte kam. Lesen lässt er sich auf der Seite des Meetings
export function adminMeeting(meeting, baseUrl, now = Date.now()) {
    const { chat, ...rest } = meeting;
    const last = Array.isArray(chat) ? chat.at(-1) : undefined;
    return {
        ...rest,
        ...(last ? { chatInfo: { count: chat.length, name: last.name, at: last.at } } : {}),
        status: statusOf(meeting, now),
        url: `${baseUrl}/${meeting.code}`,
    };
}

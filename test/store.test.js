import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MeetingStore } from '../server/store.js';
import { meetingData, minutesFromNow, tempDir } from './helpers.js';

const newFile = () => path.join(tempDir('meet-store-'), 'data', 'meetings.json');

describe('MeetingStore', () => {
    it('startet ohne Datei leer', () => {
        assert.deepEqual(new MeetingStore(newFile()).load().all(), []);
    });

    it('schreibt, ändert, löscht und lädt wieder', () => {
        const file = newFile();
        const store = new MeetingStore(file).load();
        store.add(meetingData('222222', minutesFromNow(-10), minutesFromNow(20), { title: 'zweiter' }));
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(-10), { title: 'erster' }));
        store.update('222222', { endedAt: minutesFromNow(0) });
        store.add(meetingData('333333', minutesFromNow(0), minutesFromNow(30)));
        store.remove('333333');

        assert.deepEqual(store.all().map((meeting) => meeting.code), ['111111', '222222']);
        assert.equal(store.get('222222').title, 'zweiter');
        assert.equal(store.get('333333'), undefined);

        const reloaded = new MeetingStore(file).load();
        assert.deepEqual(reloaded.all(), store.all());
        assert.equal(reloaded.get('222222').endedAt, minutesFromNow(0));
    });

    it('nimmt mit undefined ein Feld weg, auch aus der Datei', () => {
        const file = newFile();
        const store = new MeetingStore(file).load();
        store.add(meetingData('123456', minutesFromNow(-90), minutesFromNow(-30), { closedAt: minutesFromNow(-30), endedAt: undefined }));
        // Das Feld war nie in der Datei
        assert.equal('endedAt' in new MeetingStore(file).load().get('123456'), false);

        const reopened = store.update('123456', { endsAt: minutesFromNow(30), closedAt: undefined });
        assert.equal('closedAt' in reopened, false);
        assert.equal('closedAt' in new MeetingStore(file).load().get('123456'), false);
        assert.equal(reopened.endsAt, minutesFromNow(30));
    });

    it('hinterlässt keine temporäre Datei', () => {
        const file = newFile();
        new MeetingStore(file).load().add(meetingData('123456', minutesFromNow(0), minutesFromNow(10)));
        assert.deepEqual(fs.readdirSync(path.dirname(file)), ['meetings.json']);
    });

    it('meldet eine kaputte Datei statt Daten zu verlieren', () => {
        const file = newFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '{ kaputt');
        assert.throws(() => new MeetingStore(file).load());
    });

    it('legt für eine unbekannte Zahl keinen Datensatz an', () => {
        const file = newFile();
        const store = new MeetingStore(file).load();
        store.add(meetingData('123456', minutesFromNow(0), minutesFromNow(30)));
        assert.throws(() => store.update('654321', { closedAt: minutesFromNow(5) }), /654321 nicht gefunden/);
        assert.deepEqual(store.all().map((meeting) => meeting.code), ['123456']);
        assert.deepEqual(new MeetingStore(file).load().all().map((meeting) => meeting.code), ['123456']);
    });

    it('lädt Datensätze ohne Zahl nicht', () => {
        const file = newFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ version: 1, meetings: [{ title: 'ohne Zahl' }, null, { code: '123456', startsAt: 'x' }] }));
        assert.deepEqual(new MeetingStore(file).load().all().map((meeting) => meeting.code), ['123456']);
    });

    it('speichert Einstellungen neben den Meetings und lädt sie wieder', () => {
        const file = newFile();
        const store = new MeetingStore(file).load();
        assert.deepEqual(store.getSetting('siren'), {});
        store.add(meetingData('123456', minutesFromNow(-10), minutesFromNow(20)));
        store.setSetting('siren', { enabled: true, homeyId: 'abc' });

        const reloaded = new MeetingStore(file).load();
        assert.deepEqual(reloaded.getSetting('siren'), { enabled: true, homeyId: 'abc' });
        assert.equal(reloaded.all().length, 1);
    });
});

describe('MeetingStore: Chat permanenter Meetings', () => {
    it('hängt an, erkennt Doppelte, behält die neuesten und lädt sie wieder', () => {
        const file = newFile();
        const store = new MeetingStore(file).load();
        store.add({ code: '12345678', permanent: true, startsAt: minutesFromNow(0) });
        assert.deepEqual(store.chat('12345678'), []);
        assert.deepEqual(store.chat('87654321'), []);
        for (const id of ['a', 'b', 'c']) assert.equal(store.addChatMessage('12345678', { id, text: id }, 2), true);
        assert.equal(store.addChatMessage('12345678', { id: 'c', text: 'nochmal' }, 2), false);
        assert.deepEqual(new MeetingStore(file).load().chat('12345678').map(({ text }) => text), ['b', 'c']);
    });
});

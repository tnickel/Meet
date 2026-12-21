import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MeetingScheduler } from '../server/scheduler.js';
import { BASE_TIME, FakeLiveKit, meetingData, minutesFromNow, newStore, silentLog } from './helpers.js';

const DAY_MINUTES = 24 * 60;

// Testaufbau: Uhr steht auf 14:00 UTC, Zeitangaben sind Minuten relativ dazu
function setup() {
    const store = newStore();
    const livekit = new FakeLiveKit();
    const clock = { now: BASE_TIME };
    const scheduler = new MeetingScheduler({
        store,
        livekit,
        now: () => clock.now,
        intervalMs: 1e9,
        log: silentLog,
    });
    return { store, livekit, clock, scheduler };
}

describe('MeetingScheduler', () => {
    it('schließt ein Meeting, dessen Zeit gerade abgelaufen ist', async () => {
        const { store, livekit, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
        assert.equal(store.get('111111').closedAt, minutesFromNow(0));
    });

    it('verschont geplante und aktive Meetings', async () => {
        const { store, livekit, clock, scheduler } = setup();
        clock.now = BASE_TIME - 10 * 60_000;
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(20)));
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, []);
        assert.equal(store.get('111111').closedAt, undefined);
    });

    it('schließt jedes Meeting nur einmal', async () => {
        const { store, livekit, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        await scheduler.tick();
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
    });

    it('schließt auch ein vom Admin vorzeitig beendetes Meeting', async () => {
        const { store, livekit, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(20), { endedAt: minutesFromNow(-5) }));
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
    });

    it('lässt ein Meeting nach Ablauf laufen, solange jemand drin ist, und schließt es eine Minute nach dem Letzten', async () => {
        const { store, livekit, clock, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        livekit.join('111111', 'anna');
        await scheduler.tick();
        clock.now = BASE_TIME + 3 * 60 * 60_000;
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, []);
        assert.equal(store.get('111111').overtime, true);

        // Kurz weg und wieder da: Die Minute beginnt danach von vorn
        livekit.rooms.get('111111').clear();
        await scheduler.tick();
        clock.now += 59_000;
        await scheduler.tick();
        livekit.join('111111', 'anna');
        clock.now += 1000;
        await scheduler.tick();
        livekit.rooms.get('111111').clear();
        clock.now += 1000;
        await scheduler.tick();
        clock.now += 59_000;
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, []);

        clock.now += 1000;
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
        assert.equal(store.get('111111').overtime, undefined);
        assert.equal(store.get('111111').closedAt, new Date(clock.now).toISOString());
    });

    it('schließt ein von der Verwaltung beendetes Meeting, auch wenn noch jemand drin ist', async () => {
        const { store, livekit, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-60), minutesFromNow(-30), { overtime: true, endedAt: minutesFromNow(0) }));
        livekit.join('111111', 'anna');
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
    });

    it('schließt nicht, wenn die Verwaltung während der Abfrage verlängert', async () => {
        const { store, livekit, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        livekit.countParticipants = async () => {
            store.update('111111', { endsAt: minutesFromNow(30) });
            return 0;
        };
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, []);
        assert.equal(store.get('111111').closedAt, undefined);
    });

    it('fragt für permanente Meetings nie bei LiveKit nach und räumt sie erst 30 Tage nach dem Beenden weg', async () => {
        const { store, livekit, clock, scheduler } = setup();
        let asked = 0;
        livekit.countParticipants = async () => (asked += 1);
        store.add({ code: '12345678', permanent: true, title: '', startsAt: minutesFromNow(0) });
        clock.now = BASE_TIME + 400 * DAY_MINUTES * 60_000;
        await scheduler.tick();
        assert.equal(asked, 0);
        assert.deepEqual(livekit.deleted, []);
        assert.ok(store.get('12345678'));

        store.update('12345678', { endedAt: new Date(clock.now).toISOString(), closedAt: new Date(clock.now).toISOString() });
        clock.now += 31 * DAY_MINUTES * 60_000;
        await scheduler.tick();
        assert.equal(store.get('12345678'), undefined);
    });

    it('versucht es nach einem Fehler nach einer Pause erneut', async () => {
        const { store, livekit, clock, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        livekit.failNext = true;

        await scheduler.tick();
        assert.equal(store.get('111111').closedAt, undefined);

        await scheduler.tick();
        assert.deepEqual(livekit.deleted, []);

        clock.now = BASE_TIME + 10_000;
        await scheduler.tick();
        assert.deepEqual(livekit.deleted, ['111111']);
        assert.equal(store.get('111111').closedAt, new Date(clock.now).toISOString());
    });

    it('entfernt Meetings, die länger als 30 Tage vorbei sind', async () => {
        const { store, scheduler } = setup();
        store.add(meetingData('111111', minutesFromNow(-31 * DAY_MINUTES), minutesFromNow(-31 * DAY_MINUTES + 30)));
        store.add(meetingData('222222', minutesFromNow(-29 * DAY_MINUTES), minutesFromNow(-29 * DAY_MINUTES + 30)));
        await scheduler.tick();
        assert.deepEqual(store.all().map((meeting) => meeting.code), ['222222']);
    });

    it('führt einen Lauf nie doppelt aus', async () => {
        const { scheduler } = setup();
        const first = scheduler.scheduleTick();
        const second = scheduler.scheduleTick();
        assert.equal(first, second);
        await first;
        assert.notEqual(scheduler.scheduleTick(), first);
    });

    it('startet regelmäßige Läufe und endet sauber mit stop', async () => {
        const { scheduler } = setup();
        scheduler.intervalMs = 20;
        scheduler.start();
        assert.notEqual(scheduler.timer, null);
        await scheduler.stop();
        assert.equal(scheduler.timer, null);
    });

    it('protokolliert einen fehlgeschlagenen Versuch als Fehler', async () => {
        const { store, livekit, scheduler } = setup();
        const errors = [];
        scheduler.log = { ...silentLog, error: (message, error) => errors.push([message, error]) };
        store.add(meetingData('111111', minutesFromNow(-30), minutesFromNow(0)));
        livekit.failNext = true;

        await scheduler.scheduleTick();
        assert.equal(errors.length, 1);
        assert.match(errors[0][0], /Raum 111111/);
        assert.match(String(errors[0][1]?.message), /ECONNREFUSED/);
    });

    it('räumt alte Meetings höchstens einmal am Tag auf', async () => {
        const { store, clock, scheduler } = setup();
        const HOUR = 60;
        const codes = () => store.all().map((meeting) => meeting.code);
        store.add(meetingData('111111', minutesFromNow(-31 * DAY_MINUTES), minutesFromNow(-30 * DAY_MINUTES - 2 * HOUR)));
        store.add(meetingData('222222', minutesFromNow(-31 * DAY_MINUTES), minutesFromNow(-30 * DAY_MINUTES + HOUR)));

        await scheduler.tick();
        assert.deepEqual(codes(), ['222222']);

        // Inzwischen ebenfalls älter als 30 Tage, aber der nächste Lauf kommt erst morgen
        clock.now = BASE_TIME + 2 * HOUR * 60_000;
        await scheduler.tick();
        assert.deepEqual(codes(), ['222222']);

        clock.now = BASE_TIME + 24 * 60 * 60_000;
        await scheduler.tick();
        assert.deepEqual(codes(), []);
    });
});

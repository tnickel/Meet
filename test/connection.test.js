import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    LOSS_STEPS_PERCENT,
    RTT_STEPS_MS,
    createConnectionMonitor,
    describeConnection,
    judge,
    listStats,
    readMediaStats,
    roundLoss,
    roundRtt,
    stepOf,
} from '../src/client/connection.js';

describe('stepOf', () => {
    it('teilt Antwortzeit und Verlust in grün, gelb, orange, rot', () => {
        assert.equal(stepOf(0, RTT_STEPS_MS), 0);
        assert.equal(stepOf(150, RTT_STEPS_MS), 0);
        assert.equal(stepOf(150.1, RTT_STEPS_MS), 1);
        assert.equal(stepOf(300, RTT_STEPS_MS), 1);
        assert.equal(stepOf(300.1, RTT_STEPS_MS), 2);
        assert.equal(stepOf(600, RTT_STEPS_MS), 2);
        assert.equal(stepOf(600.1, RTT_STEPS_MS), 3);
        assert.equal(stepOf(5000, RTT_STEPS_MS), 3);

        assert.equal(stepOf(0, LOSS_STEPS_PERCENT), 0);
        assert.equal(stepOf(1, LOSS_STEPS_PERCENT), 0);
        assert.equal(stepOf(2, LOSS_STEPS_PERCENT), 1);
        assert.equal(stepOf(3, LOSS_STEPS_PERCENT), 1);
        assert.equal(stepOf(5, LOSS_STEPS_PERCENT), 2);
        assert.equal(stepOf(20, LOSS_STEPS_PERCENT), 3);
    });

    it('meldet für fehlende oder ungültige Werte „nicht gemessen"', () => {
        for (const value of [undefined, null, NaN, Infinity, -1, '120']) {
            assert.equal(stepOf(value, RTT_STEPS_MS), null, String(value));
        }
    });
});

describe('judge', () => {
    it('nimmt die schlechteste Einzelnote', () => {
        assert.equal(judge({ rttMs: 40, lossPercent: 0 }).level, 'green');
        assert.equal(judge({ rttMs: 40, lossPercent: 2 }).level, 'yellow');
        // Gute Antwortzeit, aber spürbarer Verlust
        assert.equal(judge({ rttMs: 40, lossPercent: 5 }).level, 'orange');
        assert.equal(judge({ rttMs: 700, lossPercent: 0 }).level, 'red');
        assert.equal(judge({ rttMs: 40, lossPercent: 0, quality: 'excellent' }).worst, 'Antwortzeit');
        assert.equal(judge({ rttMs: 40, lossPercent: 5 }).worst, 'Paketverlust');
    });

    it('folgt der Einschätzung des Meeting-Servers', () => {
        assert.equal(judge({ rttMs: 40, quality: 'good' }).level, 'yellow');
        assert.equal(judge({ rttMs: 40, quality: 'good' }).worst, 'Meetingserver');
        assert.equal(judge({ rttMs: 40, quality: 'poor' }).level, 'red');
        assert.equal(judge({ rttMs: 40, quality: 'lost' }).level, 'red');
        assert.equal(judge({ rttMs: 40, quality: 'unknown' }).level, 'green');
        // Besser als der Server: unsere Messwerte gelten
        assert.equal(judge({ rttMs: 40, quality: 'excellent', lossPercent: 9 }).level, 'red');
    });

    it('ist unbekannt ohne jeden Messwert', () => {
        assert.deepEqual(judge({}), { index: null, level: 'unknown', label: 'unbekannt', worst: null });
        assert.equal(judge().level, 'unknown');
    });
});

describe('describeConnection', () => {
    const base = { state: 'online', index: 0, rttMs: 48, lossPercent: 0, source: 'medien' };

    it('nennt Zustand, Werte und die Quelle der Messung', () => {
        assert.equal(
            describeConnection(base),
            'Verbindung gut. Antwortzeit 48 ms, Paketverlust 0,0 %. Gemessen an der Leitung für Ton und Bild.',
        );
        assert.equal(
            describeConnection({ ...base, state: 'pending' }),
            'Die Verbindung zum Meeting wird gemessen…',
        );
        assert.equal(
            describeConnection({ ...base, state: 'offline' }),
            'Verbindung unterbrochen. Es wird versucht, sie wiederherzustellen.',
        );
    });

    it('schreibt Prozent mit Komma und erklärt die Schätzung über die Webseite', () => {
        assert.equal(
            describeConnection({ ...base, index: 2, rttMs: 450, lossPercent: 4.25, source: 'webseite' }),
            'Verbindung eingeschränkt, Ton und Bild können stocken. Antwortzeit 450 ms, Paketverlust 4,3 %. Geschätzt über die Webseite, weil gerade weder Ton noch Bild fließen.',
        );
    });

    it('kommt ohne Messwerte aus, wenn nur der Server urteilt', () => {
        assert.equal(describeConnection({ ...base, index: 3, rttMs: null, lossPercent: null }), 'Verbindung schlecht, mit Unterbrechungen rechnen. Gemessen an der Leitung für Ton und Bild.');
    });
});

describe('listStats', () => {
    const entries = [
        { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
        { id: 'CP1', type: 'candidate-pair', state: 'succeeded', bytesSent: 500, currentRoundTripTime: 0, totalRoundTripTime: 0.004, responsesReceived: 4 },
    ];

    it('liest einen Bericht mit values(), mit forEach() oder als Wiederholung', () => {
        assert.deepEqual(listStats(new Map(entries.map((entry) => [entry.id, entry]))), entries);
        assert.deepEqual(
            listStats({ forEach: (fn) => entries.forEach((entry) => fn(entry, entry.id)) }),
            entries,
        );
        assert.deepEqual(listStats(new Set(entries)), entries);
        assert.deepEqual(listStats(null), []);
        assert.deepEqual(listStats({}), []);
    });
});

describe('readMediaStats', () => {
    // Ein Bericht, wie ihn Chrome für die eigene Ton- und Kameraspur liefert
    function report({ rtt = 0.042, pairRtt = 0.031, sent = 1000, lost = 0, received = 500, inboundLost = 0 } = {}) {
        return new Map(
            Object.entries({
                T1: { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
                CP1: {
                    id: 'CP1',
                    type: 'candidate-pair',
                    state: 'succeeded',
                    bytesSent: 900_000,
                    currentRoundTripTime: pairRtt,
                    totalRoundTripTime: pairRtt * 20,
                    responsesReceived: 20,
                },
                CP2: { id: 'CP2', type: 'candidate-pair', state: 'failed', bytesSent: 0, currentRoundTripTime: 5 },
                O1: { id: 'O1', type: 'outbound-rtp', kind: 'audio', packetsSent: sent },
                O2: { id: 'O2', type: 'outbound-rtp', kind: 'video', packetsSent: sent },
                R1: { id: 'R1', type: 'remote-inbound-rtp', kind: 'audio', packetsLost: lost, roundTripTime: rtt },
                R2: { id: 'R2', type: 'remote-inbound-rtp', kind: 'video', packetsLost: lost, roundTripTime: rtt + 0.002 },
                I1: { id: 'I1', type: 'inbound-rtp', kind: 'audio', packetsReceived: received, packetsLost: inboundLost },
                X1: { id: 'X1', type: 'certificate' },
            }),
        );
    }

    it('nimmt die vom Server gemeldete Antwortzeit, gemittelt über die Spuren', () => {
        const stats = readMediaStats(report());
        assert.equal(Math.round(stats.rttMs * 1000) / 1000, 43);
    });

    it('fällt auf die Kandidatenverbindung zurück, wenn der Server nichts meldet', () => {
        const entries = [...report().values()].filter((entry) => entry.type !== 'remote-inbound-rtp');
        assert.equal(Math.round(readMediaStats(new Map(entries.map((entry) => [entry.id, entry]))).rttMs * 1000) / 1000, 31);

        // Ohne Einzelwerte den Durchschnitt seit Beginn; mindestens 1 ms
        const pair = entries.find((entry) => entry.id === 'CP1');
        delete pair.currentRoundTripTime;
        pair.totalRoundTripTime = 0.0035;
        pair.responsesReceived = 7;
        assert.equal(readMediaStats(new Map(entries.map((entry) => [entry.id, entry]))).rttMs, 1);
    });

    it('zählt den Verlust in beide Richtungen, beim ersten Mal seit Beginn', () => {
        // Verlust beim Senden: 2 × 20 von 2 × 1000 Paketen; beim Empfang: 10 von 510
        const stats = readMediaStats(report({ lost: 20, sent: 1000, inboundLost: 10, received: 500 }));
        assert.equal(Math.round(stats.lossPercent * 100) / 100, 1.99);
        assert.deepEqual(stats.totals, { lost: 50, sent: 2510 });
    });

    it('bezieht späteren Verlust auf den Zeitraum seit der letzten Messung', () => {
        const first = readMediaStats(report({ lost: 20, sent: 1000, received: 500, inboundLost: 10 }));
        const later = readMediaStats(report({ lost: 170, sent: 2000, received: 1500, inboundLost: 10 }), first);
        // Neu verloren: 2 × 150 beim Senden und 10 beim Empfang = 300, bezogen auf 3000 gesendete
        assert.equal(Math.round(later.lossPercent * 100) / 100, 10);
    });

    it('beginnt nach einem Neuaufbau der Verbindung wieder von vorn', () => {
        const first = readMediaStats(report({ lost: 500, sent: 10_000 }));
        const restarted = readMediaStats(report({ lost: 3, sent: 100, received: 0 }), first);
        // Die Zähler stehen auf 0: nicht negativ rechnen, sondern den Stand seit dem Neuaufbau nehmen
        assert.equal(restarted.lossPercent, 3);
    });

    it('meldet keinen Verlust, solange nichts gesendet wurde', () => {
        assert.equal(readMediaStats(report({ sent: 0, received: 0 })).lossPercent, null);
        const first = readMediaStats(report({ sent: 1000 }));
        // Zwischen zwei Messungen flossen keine Pakete: kein neuer Verlustwert
        assert.equal(readMediaStats(report({ sent: 1000 }), first).lossPercent, 0);
    });

    it('liefert null ohne Einträge', () => {
        assert.equal(readMediaStats(new Map()), null);
        assert.equal(readMediaStats(null), null);
    });
});

describe('Anzeigeformat', () => {
    it('rundet die Antwortzeit fein bei kleinen, in Schritten bei großen Werten', () => {
        assert.equal(roundRtt(null), null);
        assert.equal(roundRtt(0.2), 1);
        assert.equal(roundRtt(47.6), 48);
        assert.equal(roundRtt(99.9), 100);
        assert.equal(roundRtt(123), 125);
        assert.equal(roundRtt(499), 500);
        assert.equal(roundRtt(612), 610);
    });

    it('rundet den Verlust auf eine Nachkommastelle', () => {
        assert.equal(roundLoss(null), null);
        assert.equal(roundLoss(0), 0);
        assert.equal(roundLoss(4.25), 4.3);
        assert.equal(roundLoss(12.34), 12.3);
    });
});

describe('createConnectionMonitor', () => {
    const collect = (options) => {
        const views = [];
        const monitor = createConnectionMonitor({ onChange: (view) => views.push(view), ...options });
        return { monitor, views };
    };

    it('beginnt mit „wird gemessen"', () => {
        const { monitor } = collect();
        assert.equal(monitor.current.state, 'pending');
        assert.equal(monitor.current.text, 'Die Verbindung zum Meeting wird gemessen…');
    });

    it('gibt jede Messung als fertigen Zustand bekannt', () => {
        const { monitor, views } = collect();
        monitor.sample({ rttMs: 48, lossPercent: 0.2, quality: 'excellent', source: 'medien' });
        assert.equal(views.length, 1);
        assert.deepEqual(
            (({ state, level, label, index, rttMs, lossPercent, source, worst }) => ({ state, level, label, index, rttMs, lossPercent, source, worst }))(views[0]),
            { state: 'online', level: 'green', label: 'gut', index: 0, rttMs: 48, lossPercent: 0.2, source: 'medien', worst: 'Antwortzeit' },
        );
        assert.equal(monitor.current, views[0]);
    });

    it('glättet: ein einzelner Ausreißer wechselt nicht sofort die Farbe', () => {
        const { monitor, views } = collect({ smoothing: 0.5 });
        for (const rttMs of [100, 100, 100, 700]) monitor.sample({ rttMs });
        assert.deepEqual(
            views.map((view) => view.rttMs),
            [100, 100, 100, 400],
        );
        assert.equal(views[3].level, 'orange');
    });

    it('bewertet den geglätteten Wert: ein einzelner schlechter Wert hebt die Stufe nur teilweise', () => {
        const { monitor, views } = collect({ smoothing: 0.5 });
        monitor.sample({ rttMs: 100 });
        monitor.sample({ rttMs: 900 });
        // Geglättet 500 ms: orange statt rot; erst wenn es so bleibt, wird es rot
        assert.equal(views[1].rttMs, 500);
        assert.equal(views[1].level, 'orange');
        monitor.sample({ rttMs: 900 });
        monitor.sample({ rttMs: 900 });
        assert.equal(views[3].rttMs, 800);
        assert.equal(views[3].level, 'red');
    });

    it('übernimmt fehlende Werte nicht und lässt den bisherigen Stand stehen', () => {
        const { monitor, views } = collect();
        monitor.sample({ rttMs: 50, lossPercent: 0 });
        monitor.sample({ rttMs: null, lossPercent: undefined });
        assert.equal(views[1].rttMs, 50);
        assert.equal(views[1].lossPercent, 0);
        monitor.sample({ rttMs: NaN, lossPercent: 'x' });
        assert.equal(views[2].rttMs, 50);
    });

    it('mischt die Quellen nicht: beim Wechsel beginnt die Glättung von vorn', () => {
        const { monitor, views } = collect({ smoothing: 0.5 });
        monitor.sample({ rttMs: 20, source: 'medien' });
        monitor.sample({ rttMs: 300, source: 'webseite' });
        assert.equal(views[1].rttMs, 300);
        assert.equal(views[1].level, 'yellow');
        assert.equal(views[1].source, 'webseite');
        monitor.sample({ rttMs: 100, source: 'webseite' });
        assert.equal(views[2].rttMs, 200);
    });

    it('zeigt getrennt als rot ohne Zahl und rechnet nach dem Zurücksetzen neu', () => {
        const { monitor, views } = collect();
        monitor.sample({ rttMs: 30 });
        monitor.offline();
        assert.equal(views[1].state, 'offline');
        assert.equal(views[1].level, 'red');
        assert.equal(views[1].rttMs, null);
        assert.match(views[1].text, /unterbrochen/);

        monitor.reset();
        assert.equal(views[2].state, 'pending');
        monitor.sample({ rttMs: 30 });
        assert.equal(views[3].rttMs, 30);
    });

    it('folgt einer Verschlechterung durch den Meeting-Server sofort', () => {
        const { monitor, views } = collect();
        monitor.sample({ rttMs: 20, quality: 'excellent' });
        monitor.sample({ rttMs: 20, quality: 'poor' });
        assert.equal(views[1].level, 'red');
        assert.equal(views[1].label, 'schlecht');
        assert.match(views[1].text, /Verbindung schlecht/);
    });
});

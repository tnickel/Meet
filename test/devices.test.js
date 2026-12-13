import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deviceOptions } from '../src/client/devices.js';

const device = (deviceId, label) => ({ deviceId, label, kind: 'audioinput' });

describe('deviceOptions', () => {
    it('listet die Geräte mit ihren Namen und markiert das aktive', () => {
        const result = deviceOptions(
            [device('a', 'Mikrofon 1'), device('b', 'Headset'), device('c', 'Mikrofon 2')],
            'b',
        );
        assert.deepEqual(result.options, [
            { value: 'a', label: 'Mikrofon 1' },
            { value: 'b', label: 'Headset' },
            { value: 'c', label: 'Mikrofon 2' },
        ]);
        assert.equal(result.selected, 'b');
    });

    it('nummeriert Geräte ohne Namen, solange der Browser sie noch nicht verrät', () => {
        const result = deviceOptions([device('a', ''), device('b', '')], 'a');
        assert.deepEqual(
            result.options.map((option) => option.label),
            ['Gerät 1', 'Gerät 2'],
        );
        assert.equal(result.selected, 'a');
    });

    it('bietet „Automatisch" an, wenn der Browser kein Gerät findet', () => {
        for (const devices of [[], undefined, null, 'x']) {
            assert.deepEqual(deviceOptions(devices, 'a'), { options: [{ value: '', label: 'Automatisch' }], selected: '' });
        }
    });

    it('zeigt bei verschwundenem aktiven Gerät den ersten Eintrag als gewählt', () => {
        const result = deviceOptions([device('a', 'A'), device('b', 'B')], 'weg');
        assert.equal(result.selected, 'a');
    });
});

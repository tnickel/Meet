// Was tun, nachdem die Verbindung zum Meeting abriss? Diese Datei weiß nichts von der
// Anzeige, sie lässt sich im Node testen.
//
//   ended  Das Meeting ist vorbei: Der Zeitraum ist abgelaufen oder die Verwaltung hat
//          den Raum aufgelöst. Erneutes Beitreten zwecklos.
//   retry  Ein kurzer Abriss innerhalb der Meeting-Zeit (WLAN-Wechsel, Neustart des
//          Meeting-Servers): einmal automatisch erneut beitreten.
//   ask    Der zweite Abriss in Folge: nachfragen, statt es weiter zu versuchen.

// Wartezeit vor dem automatischen erneuten Beitritt
export const AUTO_REJOIN_DELAY_MS = 2000;

export function planAfterDisconnect({ reason, roomDeleted, endsAt, now, attempts }) {
    const expired = now >= Date.parse(endsAt);
    if (expired || reason === roomDeleted) return 'ended';
    // attempts: bisherige automatische Versuche in diesem Meeting
    return attempts >= 1 ? 'ask' : 'retry';
}

// Was tun, nachdem die Verbindung zum Meeting abriss? Diese Datei weiß nichts von der
// Anzeige, sie lässt sich im Node testen.
//
//   ended  Das Meeting ist vorbei: Der Server hat den Raum aufgelöst. Erneutes Beitreten
//          zwecklos. Die Uhrzeit allein sagt das nicht: Nach dem geplanten Ende läuft ein
//          Meeting weiter, solange noch jemand drin ist.
//   retry  Ein kurzer Abriss (WLAN-Wechsel, Neustart des Meeting-Servers): einmal
//          automatisch erneut beitreten. Ist es doch vorbei, sagt es der Server dabei.
//   ask    Der zweite Abriss in Folge: nachfragen, statt es weiter zu versuchen.

// Wartezeit vor dem automatischen erneuten Beitritt
export const AUTO_REJOIN_DELAY_MS = 2000;

export function planAfterDisconnect({ reason, roomDeleted, attempts }) {
    if (reason === roomDeleted) return 'ended';
    // attempts: bisherige automatische Versuche in diesem Meeting
    return attempts >= 1 ? 'ask' : 'retry';
}

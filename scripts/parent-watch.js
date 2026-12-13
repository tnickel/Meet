// Achtet darauf, ob der Elternprozess noch existiert. Endet er, wird onGone
// aufgerufen. So bleiben beim Abbruch eines Start-skripts keine Dienste übrig,
// die Ports belegt halten.

// Signal 0 beendet nichts, es prüft nur, ob der Prozess noch existiert
const isRunning = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM: der Prozess existiert, gehört nur jemand anderem
        return error.code === 'EPERM';
    }
};

export function watchParent(onGone, intervalMs = 1000) {
    const parentPid = process.ppid;
    const timer = setInterval(() => {
        // Unter Linux bekommt ein verwaister Prozess eine neue Elternnummer
        if (process.ppid === parentPid && isRunning(parentPid)) return;
        clearInterval(timer);
        onGone();
    }, intervalMs);
    // Die Wachschleife soll den Prozess allein nicht am Leben halten
    timer.unref?.();
}

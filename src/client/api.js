// Sendet eine JSON-Anfrage an den eigenen Server und liefert { ok, status, data }
export async function request(method, url, body) {
    let response;
    try {
        response = await fetch(url, {
            method,
            headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            credentials: 'same-origin',
        });
    } catch {
        // Netzwerkfehler melden wie einen nicht erreichbaren Server
        return { ok: false, status: 0, data: null };
    }

    let data = null;
    try {
        data = await response.json();
    } catch {
        // Kein JSON (z. B. Fehlerseite vom Proxy)
    }
    return { ok: response.ok, status: response.status, data };
}

# Meet

Videomeetings im Browser: Gäste geben ihren Namen und eine 6-stellige Meeting-Zahl
ein und sind drin. Meetings legt nur die Verwaltung an, sie gelten für einen festen
Zeitraum, und höchstens 5 Personen nehmen teil.

Ton und Bild laufen über einen LiveKit-Server ([Apache 2.0](https://github.com/livekit/livekit)),
der auf dem eigenen Server läuft. Außer dem Server ist kein Anbieter beteiligt.

Die ausführliche Anleitung mit Bildern liegt in [doc/ANLEITUNG.md](doc/ANLEITUNG.md):
Bedienung, Regeln, Server-Einrichtung Schritt für Schritt, Betrieb und Fehlerbehebung.

## Funktionen

- Einstieg über `https://meet.tnickel-ki.de/123456`: nur Name und Zahl, kein Login
- Verwaltung hinter Anmeldung: Meeting mit Zeitraum anlegen, Link kopieren (direkt nach
  dem Anlegen und später über das Symbol neben der Zahl), beenden
- Die Meeting-Zahl gilt nur im Zeitraum. Davor steht dort, wann es beginnt, danach
  ist es beendet. Zum Ende werden alle Teilnehmer getrennt.
- Höchstens 5 Personen pro Meeting, von LiveKit serverseitig durchgesetzt
- Mikrofon, Kamera, Bildschirm teilen, Text-Chat, Geräteauswahl. Am Handy eingerichtet
  für hochkant und quer, auch mit fünf Personen; im Querformat passen Einstieg und
  Anmeldung ohne Blättern auf den Bildschirm
- Jeder sieht oben in der Kopfzeile, wie gut seine eigene Verbindung ist: die
  Antwortzeit in Millisekunden, grün, gelb, orange oder rot
- Die Bildqualität passt sich von selbst an: Jede Kamera wird in mehreren Größen
  gesendet, und jeder bekommt die Größe, die in seine Kachel passt. Bei knapper Leitung
  stellt der Meeting-Server von selbst auf eine kleinere Größe um
- Hintergrund je Teilnehmer: Weichzeichner, eines von sechs Bildern oder ein eigenes.
  Die Erkennung läuft im Browser, ihr Modell kommt vom eigenen Server
- Begrenzte Versuche je Adresse, damit sich die Zahlen nicht raten lassen
- Die Anmeldung der Verwaltung lässt sich nicht durchprobieren: Nach 3 falschen
  Versuchen wartet die Adresse 30 Sekunden, jeder weitere Fehler verdoppelt die
  Wartezeit bis höchstens 15 Minuten; Raten aus vielen Adressen zugleich pausiert die
  Anmeldung für alle
- Protokoll mit Zeitstempel auf dem Server: Beitritte, Ablehnungen mit Grund, Fehler
  mit Aufrufverlauf. Namen stehen darin nicht

## Lokal ausprobieren

Voraussetzung ist Node.js 22.

```
npm install
npm run setup     # erzeugt .env mit Zufallsschlüsseln und zeigt das Admin-Passwort
npm run dev       # lädt LiveKit einmalig herunter und startet LiveKit und Meet
```

Danach [http://localhost:3005](http://localhost:3005) öffnen. Die Verwaltung liegt unter
[http://localhost:3005/admin](http://localhost:3005/admin). `localhost` gilt für Browser
als sichere Seite, Kamera und Mikrofon lassen sich also freigeben.

| Befehl | Zweck |
| --- | --- |
| `npm run dev` | LiveKit-Testserver und Meet zusammen starten |
| `npm test` | 247 automatische Tests von Backend und Browser-Logik (wenige Sekunden) |
| `npm run test:e2e` | alles im echten Browser durchspielen: eigener Testserver, unsichtbares Chrome, Kunstbild statt Kamera (rund 6 Minuten, braucht installiertes Chrome) |
| `npm run test:bilder` | die acht Bilder der Anleitung neu aufnehmen |
| `npm run hash-password` | Hash für ein neues Admin-Passwort erzeugen |
| `npm run build` | Frontend neu bündeln, läuft vor jedem Start automatisch |
| `npm run hintergruende` | die mitgelieferten Hintergrundbilder neu berechnen |
| `npm start` | Nur Meet starten, ohne den LiveKit-Testserver |

Was der Browser-Test alles durchspielt, wie man ihn liest und was er nicht abdeckt:
Anleitung, Abschnitt „Automatische Tests".

## Auf dem Server

Alles liegt dort in `/opt/meet` und läuft über Docker Compose. nginx bleibt, wie es
ist, und bekommt nur zwei eigene Dateien dazu: die Seite und die Begrenzungen. Diese
Schritte sind vorbereitet und noch
nicht am Server ausgeführt (Stand 13.12.2026). Ausführlich mit Prüfungen:
[doc/ANLEITUNG.md](doc/ANLEITUNG.md), Abschnitt „Auf dem Server einrichten".

1. **DNS:** `meet.tnickel-ki.de` und `turn.meet.tnickel-ki.de` als A-Records auf die
   Adresse des Servers legen.

2. **Firewall:** diese Ports in ufw freigeben.

   ```
   ufw allow 7881/tcp   # Ton und Bild über TCP
   ufw allow 7882/udp   # Ton und Bild über UDP
   ufw allow 3478/udp   # Relay für strenge Netze
   ufw allow 3478/tcp
   ufw allow 5349/tcp   # Relay über TLS
   ```

3. **Zertifikat** für beide Adressen holen.

   ```
   certbot certonly --nginx -d meet.tnickel-ki.de -d turn.meet.tnickel-ki.de
   ```

4. **Meet ablegen:** Projekt nach `/opt/meet` kopieren (Befehle zum Packen und Hochladen
   stehen in der Anleitung, Schritt 4) und `.env` aus `deploy/.env.server.example`
   anlegen. `ADMIN_PASSWORD_HASH` kommt von `npm run hash-password` (lokal im Projekt).
   Bei `LIVEKIT_KEYS` stehen API-Key und Secret noch einmal, getrennt durch `: `.

5. **Zertifikat-Kopie** für den Relay-Dienst anlegen und den Hook einrichten, der sie
   nach jeder Verlängerung neu holt.

   ```
   mkdir -p /etc/livekit/certs
   install -m 0755 /opt/meet/deploy/livekit-certs.sh /etc/letsencrypt/renewal-hooks/deploy/livekit-certs.sh
   install -m 0640 /etc/letsencrypt/live/meet.tnickel-ki.de/fullchain.pem /etc/livekit/certs/fullchain.pem
   install -m 0640 /etc/letsencrypt/live/meet.tnickel-ki.de/privkey.pem /etc/livekit/certs/privkey.pem
   ```

6. **nginx einbinden.** Zwei Dateien: die Begrenzungen gehören in den `http`-Block
   (bei Debian und Ubuntu ist `/etc/nginx/conf.d/` dort eingebunden), die Seite in
   `sites-available`. Meet bringt beides mit und hängt an keinem anderen Projekt.

   ```
   cp /opt/meet/deploy/nginx-meet-limits.conf /etc/nginx/conf.d/meet-limits.conf
   cp /opt/meet/deploy/nginx-meet.conf /etc/nginx/sites-available/meet-tnickel-ki.conf
   ln -s /etc/nginx/sites-available/meet-tnickel-ki.conf /etc/nginx/sites-enabled/
   nginx -t && systemctl reload nginx
   ```

7. **Starten.**

   ```
   cd /opt/meet && docker compose up -d --build
   docker compose ps
   ```

Danach die Prüfliste in der Anleitung („8. Alles prüfen") abarbeiten und
`doc/SERVER_DIENSTE.md` im Homepage-Projekt um Meet ergänzen.

Zeigt `ip addr` auf dem Server die öffentliche Adresse nicht direkt an einer
Netzwerkkarte, in `livekit/prod.yaml` bei `use_external_ip` auf `true` setzen.

### Im Betrieb

| Aufgabe | Befehl in `/opt/meet` |
| --- | --- |
| Fehler suchen | `docker compose logs --tail=100 app` (Meet, mit Zeitstempel und Ebene) oder `docker compose logs -f livekit` |
| Neues Update einspielen | Dateien aktualisieren, dann `docker compose up -d --build` |
| Stoppen | `docker compose down` |
| Sicherung und Rücksicherung | Befehle in der Anleitung, Abschnitt „Im Betrieb" |

Die Protokolle der Container bleiben von selbst begrenzt (je 5 Dateien zu 10 MB).
Was drinsteht und wie man es liest: Anleitung, Abschnitt „Protokoll lesen".

### Bekannte Grenze

Der Relay-Dienst hört auf Port 5349 statt auf 443, weil 443 an nginx gehört. In
Netzen, die nach außen nur Port 443 erlauben, kann der Beitritt deshalb scheitern.

## Einstellungen

| Variable | Lokal | Server |
| --- | --- | --- |
| `BASE_URL` | leer | `https://meet.tnickel-ki.de` |
| `HOST` | `127.0.0.1` | `127.0.0.1` |
| `TRUST_PROXY` | `false` | `true`, damit die echte Adresse hinter nginx durchgereicht wird |
| `LIVEKIT_URL` | `http://127.0.0.1:7880` | `http://127.0.0.1:7880` |
| `LIVEKIT_PUBLIC_URL` | `ws://localhost:7880` | `wss://meet.tnickel-ki.de` |
| `LIVEKIT_API_KEY` | `devkey` | frei gewählt |
| `LIVEKIT_API_SECRET` | aus `livekit/dev.yaml` | frei gewählt |
| `LIVEKIT_KEYS` | nicht nötig | `<API-Key>: <API-Secret>` |
| `ADMIN_USER` | `admin` | `admin` |
| `ADMIN_PASSWORD_HASH` | von `npm run setup` | von `npm run hash-password` |
| `SESSION_SECRET` | von `npm run setup` | `openssl rand -hex 48` |

## Aufbau

```
server/            Backend: Anmeldung, Meetings, Zugangstoken, automatisches Beenden
  app.js           Schnittstellen und Seiten
  meetings.js      Zeitfenster, Name, Meeting-Zahl
  scheduler.js     beendet Meetings zum Ablauf des Zeitraums
  livekit.js       Räume anlegen, zählen, löschen, Token ausstellen
  auth.js          Passwort-Hash und Anmeldungssitzung
  lockout.js       Wartezeiten nach fehlgeschlagenen Anmeldungen
  logger.js        Protokoll mit Zeitstempel und Ebene
src/client/        Quelltext der Seiten, wird nach public/js/ gebündelt
  app.js           Einstiegsseite, Meeting-Raum, Bedienung
  connection.js    Verbindungsqualität: Antwortzeit und Paketverlust lesen, bewerten, glätten
  tiles.js         rechnet Größe und Zahl der Kacheln für das Fenster
  background.js    Hintergrund: Auswahl, Speichern, Verwaltung der Erkennung
  hintergrund.js   Hintergrund-Erkennung, eigenes Bündel, wird erst bei Bedarf geladen
  chat.js, messages.js, rejoin.js, devices.js, admin-list.js, ui.js
                   die übrige Logik der Seiten, je Datei ohne Anzeige und im Node testbar
public/            Einstiegsseite, Meeting-Raum, Verwaltung, Stylesheet
  hintergrund/     Erkennungsmodell und WebAssembly für den Hintergrund
  hintergruende/   angebotene Hintergrundbilder mit verzeichnis.json
scripts/           Setup, lokaler Start, Bündeln, Passwort-Hash, Hintergrundbilder
test/              automatische Tests (npm test)
  e2e/             Bildschirm-Tests im echten Browser (npm run test:e2e, npm run test:bilder)
livekit/           dev.yaml für lokal, prod.yaml für den Server
deploy/            nginx-Seite, nginx-Begrenzungen, Zertifikat-Hook, Vorlage für .env
doc/               Anleitung (doc/ANLEITUNG.md) und Bilder
Dockerfile, docker-compose.yml   Betrieb auf dem Server
```

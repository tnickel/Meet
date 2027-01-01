# Meet

Videomeetings im Browser: Gäste geben ihren Namen und eine Meeting-Zahl
ein und sind drin. Meetings legt nur die Verwaltung an, sie gelten für einen festen
Zeitraum oder permanent, und höchstens 20 Personen nehmen teil.

Ton und Bild laufen über einen LiveKit-Server ([Apache 2.0](https://github.com/livekit/livekit)),
der auf dem eigenen Server läuft. Außer dem Server ist kein Anbieter beteiligt.

Die ausführliche Anleitung mit Bildern liegt in [doc/ANLEITUNG.md](doc/ANLEITUNG.md):
Bedienung, Regeln, Server-Einrichtung Schritt für Schritt, Betrieb und Fehlerbehebung.

## Funktionen

- Einstieg über `https://meet.tnickel-ki.de/123456`: nur Name und Zahl, kein Login
- Verwaltung hinter Anmeldung: Meeting mit Zeitraum anlegen, mit „Meeting öffnen"
  selbst hinein (die Zahl in der Liste ist derselbe Link), Link kopieren (direkt nach
  dem Anlegen und später über das Symbol neben der Zahl), Zeitraum ändern (verlängern,
  verlegen, ein abgelaufenes wieder öffnen; die Leute im Raum sehen das neue Ende
  sofort), beenden, beendete ausblenden. Unter einem Meeting steht, wer vor seinem
  Anfang anklopfte: Name, Zahl der Versuche, Uhrzeit
- Die Meeting-Zahl (6 Stellen) gilt nur im Zeitraum. Davor steht dort, wann es beginnt.
  Danach läuft das Meeting weiter, solange noch jemand drin ist, und endet eine Minute
  nach dem Letzten. Permanente Meetings (8 Stellen) laufen nie ab und haben einen Chat,
  in dem sich schon vor dem Beitritt Nachrichten hinterlassen lassen. Ein Punkt unter der
  Überschrift sagt es auf einen Blick: grün, das Meeting ist geöffnet; rot, es beginnt
  erst später (mit Uhrzeit); grau, es ist beendet oder die Zahl passt zu keinem
  Meeting. Er wechselt von selbst auf grün, sobald das Meeting beginnt
- Auf langsamer Leitung bleibt „Teilnehmen" gesperrt und zeigt, dass die Seite noch
  lädt: Ein Klick vorher lud die Seite neu und begann den Download von vorn. nginx
  liefert die Programmdatei gepackt aus (654 KB als rund 180 KB)
- Schutz vor dem Erraten der Meeting-Zahl: Nach 3 falschen Zahlen ist die Adresse 5
  Minuten gesperrt, dann 60 Minuten, dann jeweils 24 Stunden (in der Verwaltung
  einstellbar); dazu eine Grenze für alle Adressen zusammen (100 falsche je Minute)
- Höchstens 20 Personen pro Meeting, von LiveKit serverseitig durchgesetzt
- Mikrofon, Kamera, Bildschirm teilen (mit Ton des geteilten Tabs, Vollbild des
  geteilten Bilds), Text-Chat, Geräteauswahl mit Anzeige, ob das Mikrofon etwas
  aufnimmt. Am Handy eingerichtet für hochkant und quer, auch mit fünf Personen; im
  Querformat passen Einstieg und Anmeldung ohne Blättern auf den Bildschirm
- Tastaturkürzel am Computer (Mikrofon, Kamera, Teilen, Chat, Vollbild, Verlassen),
  Übersicht per `?`. Vor dem Verlassen fragt die Seite nach. Ist man allein im Raum,
  steht da, wie die anderen beitreten, mit „Link kopieren"
- Jeder sieht oben in der Kopfzeile, wie gut seine eigene Verbindung ist: die
  Antwortzeit in Millisekunden, grün, gelb, orange oder rot
- Die Bildqualität passt sich von selbst an: Jede Kamera wird in mehreren Größen
  gesendet, und jeder bekommt die Größe, die in seine Kachel passt. Bei knapper Leitung
  stellt der Meeting-Server von selbst auf eine kleinere Größe um
- Hintergrund je Teilnehmer: Weichzeichner, eines von sechs Bildern oder ein eigenes, mit
  Reglern zur Feineinstellung.
  Die Erkennung läuft im Browser, ihre Modelle kommen vom eigenen Server. Vorgabe ist Robust
  Video Matting, wenn die Grafikkarte es flüssig schafft, sonst bleibt der Hintergrund aus, mit
  Hinweis. Von Hand wählen lassen sich auch LiteMatte, LiveKit, Twilio und die eigene Erkennung
  in drei Stufen, vom kleinen Modell auf dem Prozessor bis zu MODNet auf der Grafikkarte
- Begrenzte Versuche je Adresse, damit sich die Zahlen nicht raten lassen
- Die Anmeldung der Verwaltung lässt sich nicht durchprobieren: Nach 3 falschen
  Versuchen wartet die Adresse 30 Sekunden, jeder weitere Fehler verdoppelt die
  Wartezeit bis höchstens 15 Minuten; Raten aus vielen Adressen zugleich pausiert die
  Anmeldung für alle
- Protokoll mit Zeitstempel auf dem Server: Beitritte, Ablehnungen mit Grund, Fehler
  mit Aufrufverlauf. Namen stehen darin nur bei einem Versuch vor dem Anfang eines
  Meetings: mit geplanter Anfangszeit und Uhrzeit des Versuchs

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
| `npm test` | 415 automatische Tests von Backend und Browser-Logik (wenige Sekunden) |
| `npm run test:e2e` | alles im echten Browser durchspielen, rund 340 Prüfungen: eigener Testserver, unsichtbares Chrome, Kunstbild statt Kamera (rund 9 Minuten, braucht installiertes Chrome). Die Hintergrund-Erkennung rechnet dabei mit der kleinen Stufe; `npm run test:e2e -- --starke-karte` prüft die starke (braucht eine schnelle Grafikkarte) |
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
Schritte sind am 13.12.2026 ausgeführt und geprüft; Meet läuft unter
[https://meet.tnickel-ki.de](https://meet.tnickel-ki.de). Ausführlich mit Prüfungen und
dem, was noch offen ist: [doc/ANLEITUNG.md](doc/ANLEITUNG.md), Abschnitt „Auf dem Server
einrichten".

1. **DNS:** `meet.tnickel-ki.de` und `turn.meet.tnickel-ki.de` als A-Records auf die
   Adresse des Servers legen.

2. **Firewall:** diese Ports in ufw freigeben.

   ```
   ufw allow 7881/tcp   # Ton und Bild über TCP
   ufw allow 7882/udp   # Ton und Bild über UDP
   ufw allow 3478/udp   # Relay für strenge Netze
   ufw allow 5349/tcp   # Relay über TLS (wirkt bislang nicht, siehe unten)
   ```

3. **Zertifikat** für beide Adressen holen. Let's Encrypt ruft dafür unter jedem Namen
   eine Datei über Port 80 ab: zuerst eine Übergangs-Seite für Port 80 anlegen, die beide
   Namen führt und den Pfad der Prüfdateien aus `/var/www/letsencrypt` ausliefert (Inhalt
   in der Anleitung), das Verzeichnis mit `mkdir -p /var/www/letsencrypt` anlegen, dann:

   ```
   certbot certonly --webroot -w /var/www/letsencrypt -d meet.tnickel-ki.de -d turn.meet.tnickel-ki.de
   ```

   Mit `--webroot` legt certbot nur eine Datei in das Verzeichnis ab. nginx wird dabei
   nicht verändert und nicht neu geladen.

4. **Meet ablegen:** Projekt nach `/opt/meet` kopieren. Das Paket schnürt git aus dem
   letzten Commit (Befehle dazu stehen in der Anleitung, Schritt 4); dabei schreibt es
   die Commit-Nummer nach `build.json`, und die Verwaltung zeigt später, welche Fassung
   läuft. `.env` aus `deploy/.env.server.example`
   anlegen. `ADMIN_PASSWORD_HASH` kommt von `npm run hash-password` (lokal im Projekt),
   mitsamt den einfachen Anführungszeichen: Docker Compose ersetzt sonst alles nach dem
   `$` im Hash, und keine Anmeldung gelingt mehr. Bei `LIVEKIT_KEYS` stehen API-Key und
   Secret noch einmal, getrennt durch `: `.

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
   `sites-available`. Meet bringt beides mit und hängt an keinem anderen Projekt. Die
   Seite ersetzt die Übergangs-Seite aus Schritt 3.

   ```
   cp /opt/meet/deploy/nginx-meet-limits.conf /etc/nginx/conf.d/meet-limits.conf
   cp /opt/meet/deploy/nginx-meet.conf /etc/nginx/sites-available/meet-tnickel-ki.conf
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
| Welche Version läuft | steht in der Verwaltung rechts oben neben „Abmelden"; oder `curl -s https://meet.tnickel-ki.de/api/health` |
| Neues Update einspielen | Paket aus einem Commit schnüren (`git archive`), hochladen und entpacken, dann `docker compose up -d --build --no-deps app`; die Schritte stehen in der Anleitung, Abschnitt „Update einspielen" |
| Stoppen | `docker compose down` |
| Sicherung und Rücksicherung | Befehle in der Anleitung, Abschnitt „Im Betrieb" |

Die Protokolle der Container bleiben von selbst begrenzt (je 5 Dateien zu 10 MB).
Was drinsteht und wie man es liest: Anleitung, Abschnitt „Protokoll lesen".

### Bekannte Grenze

Der verschlüsselte Relay-Dienst wirkt auf dem Server nicht. LiveKit nennt ihn den
Browsern immer unter Port 443, und der gehört nginx, das alle Seiten ausliefert. Der
eingerichtete Port 5349 erreicht deshalb kein Browser. Ton und Bild laufen über die
direkten Wege (7882 über UDP, 7881 über TCP) und über den Relay mit UDP (3478), von
außen gemessen am 13.12.2026 über IPv4, IPv6 und TCP. In Netzen, die nach außen nur
Port 443 erlauben, scheitert der Beitritt. Auswege stehen in der Anleitung, Schritt 5.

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
  meetings.js      Zeitfenster, Name, Meeting-Zahl, wer vor dem Anfang anklopfte
  scheduler.js     schließt Meetings nach Ablauf des Zeitraums, sobald niemand mehr drin ist
  livekit.js       Räume anlegen, zählen, löschen, Token ausstellen, Ende des Meetings in den Raum geben
  auth.js          Passwort-Hash und Anmeldungssitzung
  lockout.js       Wartezeiten nach fehlgeschlagenen Anmeldungen, Sperren nach falschen Meeting-Zahlen
  logger.js        Protokoll mit Zeitstempel und Ebene
  version.js       Versionsnummer (aus package.json) und Stand (aus build.json)
src/client/        Quelltext der Seiten, wird nach public/js/ gebündelt
  app.js           Einstiegsseite, Meeting-Raum, Bedienung
  connection.js    Verbindungsqualität: Antwortzeit und Paketverlust lesen, bewerten, glätten
  tiles.js         rechnet Größe und Zahl der Kacheln für das Fenster
  shortcuts.js     Tastaturkürzel: welche Taste bewirkt was
  level.js         Aussteuerung des Mikrofons für die Anzeige im Gerätefenster
  background.js    Hintergrund: Auswahl, Speichern, Verwaltung der Erkennung
  hintergrund/     die Erkennung selbst (drei Stufen, Nachbearbeitung, fertige Lösungen), wird
                   erst bei Bedarf geladen
  copy.js          Link kopieren mit Bestätigung an der Schaltfläche
  chat.js, messages.js, rejoin.js, devices.js, admin-list.js, ui.js
                   die übrige Logik der Seiten, je Datei ohne Anzeige und im Node testbar
public/            Einstiegsseite, Meeting-Raum, Verwaltung, Stylesheet
  hintergrund/     Modelle, WebAssembly (kopiert) und Lizenztexte der Hintergrund-Erkennung
  hintergruende/   angebotene Hintergrundbilder mit verzeichnis.json
scripts/           Setup, lokaler Start, Bündeln, Passwort-Hash, Hintergrundbilder
test/              automatische Tests (npm test)
  e2e/             Bildschirm-Tests im echten Browser (npm run test:e2e, npm run test:bilder)
livekit/           dev.yaml für lokal, prod.yaml für den Server
deploy/            nginx-Seite, nginx-Begrenzungen, Zertifikat-Hook, Vorlage für .env
doc/               Anleitung (doc/ANLEITUNG.md) und Bilder
build.json         Vorlage für den Stand (Commit-Nummer); git füllt sie beim Schnüren des Pakets aus
Dockerfile, docker-compose.yml   Betrieb auf dem Server
```

# Anleitung – Meet

Videomeetings im Browser: Gäste geben ihren Namen und eine Meeting-Zahl ein
und sind drin. Meetings legst du in der Verwaltung an, sie gelten für einen festen
Zeitraum, und höchstens 20 Personen nehmen teil (bis 0.12.2 waren es 5).

**Stand: 14.12.2026.** Das Programm ist fertig und läuft auf dem Server:
[https://meet.tnickel-ki.de](https://meet.tnickel-ki.de) ist eingerichtet. Lokal getestet
mit 426 automatischen Tests von Backend und Browser-Logik (`npm test`) und einem Test,
der die Bedienung in echten Chrome-Fenstern durchspielt (`npm run test:e2e`, rund 340
Prüfungen): Einstieg, Meeting-Raum, Geräte und Hintergrund, Verbindung samt Ausfall des
Servers, Qualitätsstufen, Verwaltung und die Anordnung in elf Fenstergrößen mit 1 bis 5
Personen. Beide laufen ohne Fehler; siehe [Automatische Tests](#automatische-tests). Die
Hintergrund-Erkennung ist am 14.12.2026 neu gebaut und mit 0.8.0 überarbeitet worden (drei Stufen, siehe
[Hintergrund](#hintergrund)); sie kommt mit dem nächsten Update auf den Server.

Auf dem Server selbst geprüft ist, was in [Auf dem Server einrichten](#auf-dem-server-einrichten)
unter „8. Alles prüfen" steht, und darüber hinaus, dass Ton und Bild von außen über
IPv4, IPv6 und TCP ankommen. Dabei kam eine Grenze zum Vorschein: **Der Relay-Dienst über
TLS wirkt nicht**, weil LiveKit seinen Browsern dafür immer Port 443 nennt und der gehört
nginx (siehe [Schritt 5](#5-zertifikat-hook)). Was noch niemand geprüft hat, steht
gesammelt unter [Noch nicht geprüft](#noch-nicht-geprüft).

Die Bilder stammen vom lokalen Test. Dort heißt die Adresse `http://localhost:3005/…`,
auf dem Server steht an dieser Stelle `https://meet.tnickel-ki.de/…`. Die Kamerabilder
in den Fotos sind Testbilder: gezeichnete Figuren statt Menschen.

## Inhalt

- [Wo liegt was?](#wo-liegt-was)
- [Kurz erklärt: wie das Ganze funktioniert](#kurz-erklärt-wie-das-ganze-funktioniert)
- [Lokal starten und stoppen](#lokal-starten-und-stoppen)
- [Bedienung](#bedienung)
- [Regeln und Grenzen](#regeln-und-grenzen)
- [Auf dem Server einrichten](#auf-dem-server-einrichten)
- [Im Betrieb](#im-betrieb)
- [Fehlerbehebung](#fehlerbehebung)
- [Sicherheit](#sicherheit)
- [Einstellungen](#einstellungen)
- [Aufbau](#aufbau)
- [Noch nicht geprüft](#noch-nicht-geprüft)

## Wo liegt was?

| Was | Wo |
|---|---|
| Programm | lokal `D:\AntiGravitySoftware\GitWorkspace\Meet`, auf dem Server `/opt/meet` |
| Diese Anleitung | `doc/ANLEITUNG.md`, Bilder in `doc/bilder/` |
| Kurzfassung zum Einrichten | `README.md` |
| Dateien für den Server | `deploy/` (nginx-Seite, nginx-Begrenzungen, Zertifikat-Hook, Vorlage für `.env`), `livekit/prod.yaml`, `Dockerfile`, `docker-compose.yml` |
| Automatische Tests | `test/` (Einheitstests), `test/e2e/` (Bildschirm-Tests im Browser) |
| Einstellungen lokal | `.env` im Projektordner (enthält Schlüssel, gehört nicht ins Repository) |
| Einstellungen auf dem Server | `/opt/meet/.env` |
| Daten lokal | `data/meetings.json` |
| Daten auf dem Server | Docker-Volume `meet-data` (im Container `/app/data/meetings.json`) |
| Zugriffsprotokoll von nginx für Meet | `/var/log/nginx/meet_access.log`, siehe [Protokoll lesen](#protokoll-lesen) |
| Versionsnummer und Stand | `package.json` (Feld `version`) und `build.json` (Stand des Commits), siehe [Versionsnummer](#versionsnummer) |
| Hintergrund-Erkennung | Quelltext `src/client/hintergrund/`, Dateien `public/hintergrund/`, Herkunft und Lizenzen `public/hintergrund/QUELLEN.md`, Erklärung unter [Hintergrund](#hintergrund) |
| Sicherungen auf dem Server | `/opt/meet/backups/`, sobald der Auftrag aus [Sicherung](#sicherung) eingerichtet ist |
| nginx auf dem Server | `/etc/nginx/sites-available/meet-tnickel-ki.conf` (die Seite) und `/etc/nginx/conf.d/meet-limits.conf` (die Begrenzungen) |
| Zertifikat auf dem Server | `/etc/letsencrypt/live/meet.tnickel-ki.de/`, Kopie für den Relay-Dienst in `/etc/livekit/certs/` |
| Prüfdateien von Let's Encrypt auf dem Server | `/var/www/letsencrypt/.well-known/acme-challenge/` (legt certbot beim Holen und Verlängern an und entfernt wieder) |
| Dienste-Übersicht des Servers | `doc/SERVER_DIENSTE.md` im Homepage-Projekt |

## Kurz erklärt: wie das Ganze funktioniert

Es gibt **keine direkte Verbindung zwischen den Teilnehmern.** Jeder Browser schickt
sein eigenes Bild und seinen Ton an den LiveKit-Server auf deinem Server, und der gibt
beides an die anderen weiter. Ein solches Programm heißt SFU (Selective Forwarding Unit).
Der Server verteilt also nicht nur Adressen, er überträgt selbst den gesamten Ton und
das gesamte Bild.

Bei 5 Personen schickt jeder einen Strom hoch und empfängt vier. Bei einer direkten
Verbindung müsste jeder vier Ströme hochschicken, daran scheitern Handys und schwaches
WLAN schnell. Der Preis: Der Server trägt den ganzen Verkehr. Grob gerechnet muss er
bei 5 Personen mit Kamera im ungünstigsten Fall um die 30 Mbit/s verschicken. Meist ist
es deutlich weniger, weil jeder nur die Bildgröße bekommt, die in seine Kachel passt
(siehe [Bildqualität bei schwacher Verbindung](#bildqualität-bei-schwacher-verbindung)).

Bei 20 Personen mit Kamera empfängt jeder 19 Bilder, der Server verschickt also 380.
Gerechnet, nicht gemessen:

| Alle 20 sehen | Empfang je Person | Server verschickt |
|---|---|---|
| kleine Kacheln (Handy, Laptop; Stufe 320 × 180) | rund 3 Mbit/s | rund 60 Mbit/s |
| mittlere Kacheln (großer Bildschirm; Stufe 640 × 360) | rund 9 Mbit/s | rund 170 Mbit/s |

Das Hochladen bleibt je Person gleich, es ist immer nur das eigene Bild. Wird es eng,
hilft Kamera aus am meisten: Jede ausgeschaltete Kamera spart 19 Ströme.

| Verbindung | Weg | Wofür |
|---|---|---|
| Seiten und Schnittstelle | Browser → nginx (443) → Meet-Backend (3005) | Einstiegsseite, Anmeldung, Meeting anlegen, Beitritt |
| Signalisierung | Browser → nginx (443, Pfad `/rtc`) → LiveKit (7880) | Verbindung aushandeln: wer ist da, welche Verfahren, welche Adressen |
| Ton und Bild | Browser ↔ LiveKit direkt: 7882 (UDP) oder 7881 (TCP) | die eigentlichen Ströme |
| Notweg (Relay) | Browser ↔ LiveKit direkt: 3478 (UDP) | nur in strengen Netzen, die 7881 und 7882 blockieren. Die verschlüsselte Variante des Relays wirkt auf diesem Server nicht, siehe [Schritt 5](#5-zertifikat-hook) |

Das Meet-Backend ist die Schaltzentrale. Es ist das Einzige, das einen LiveKit-Raum
anlegen darf. Beim Beitritt prüft es Zeitraum und Platz und stellt dann ein kurzes
Zugangstoken aus, mit dem der Browser bei LiveKit anklopft. Nach dem Ende des Zeitraums
löscht es den Raum, sobald niemand mehr drin ist. Steht das Backend still,
kann niemand mehr beitreten und ein laufendes Meeting endet auch nicht von selbst.

Die Meeting-Zahl ist ein Türöffner, kein Passwort: Wer die Zahl kennt und einen
Namen angibt, kommt rein, solange das Meeting läuft und Platz ist. Geschützt wird das
über die Zeit (die Zahl gilt nur im Zeitraum) und über die Begrenzung der Versuche:
Bei einer Million möglicher Zahlen sind 26 Versuche je Minute und Adresse wenig – 20
Beitritte und sechs verschiedene Zahlen über die Zustandsprüfung der Einstiegsseite.

Das Passwort der Verwaltung ist der einzige echte Schlüssel im Programm, und es ließe
sich erraten, wenn jemand nur oft genug probiert. Deshalb muss nach drei Fehlern je
Adresse gewartet werden (30 Sekunden, mit jedem weiteren Fehler doppelt so lange), und
wer aus vielen Adressen zugleich rät, pausiert die Anmeldung für alle. Im Einzelnen
unter [Sicherheit](#sicherheit).

## Lokal starten und stoppen

Voraussetzung ist Node.js 22.

Einmalig im Projektordner:

```
npm install
npm run setup     # erzeugt .env mit Zufallsschlüsseln und zeigt das Admin-Passwort
```

Starten und stoppen:

```
npm run dev       # lädt LiveKit einmalig herunter, startet dann LiveKit und Meet
```

Beenden mit Strg+C im Fenster. Schließt du das Fenster stattdessen, beenden die
Startskripte beide Dienste von selbst. Ob wirklich nichts mehr läuft, zeigt
`netstat -ano | findstr ":3005 :7880"` (keine Zeile = frei).

| Adresse | Zweck |
|---|---|
| [http://localhost:3005](http://localhost:3005) | Einstiegsseite |
| [http://localhost:3005/admin](http://localhost:3005/admin) | Verwaltung |

- **Admin-Passwort:** `npm run setup` zeigt es einmalig an. Vergessen? Dann mit
  `npm run hash-password` ein neues setzen (mindestens 12 Zeichen), die ausgegebene
  Zeile in `.env` bei `ADMIN_PASSWORD_HASH` ersetzen und neu starten.
- **Zweite Person simulieren:** Die Meeting-Adresse in einem zweiten Fenster öffnen
  und mit anderem Namen beitreten. Kopfhörer aufsetzen, sonst pfeift es.
- **Testdaten loswerden:** Dienste stoppen und `data/meetings.json` löschen. Die Datei
  wird bei Bedarf neu angelegt.

### Automatische Tests

```
npm test            # 426 Tests von Backend und Browser-Logik, wenige Sekunden
npm run test:e2e    # die Bedienung im echten Browser durchgespielt (rund 340 Prüfungen), rund 9 Minuten
npm run test:e2e -- --starke-karte   # dasselbe, die Hintergrund-Erkennung rechnet mit MODNet
npm run test:bilder # nimmt die acht Bilder dieser Anleitung neu auf
```

`npm run test:e2e` startet für sich allein einen zweiten Meeting-Server (Ports 17880 bis
17882) und eine zweite Meet-Instanz (Port 3015) mit frischen Daten in einem temporären
Ordner. Dein `.env`, deine `data/meetings.json` und ein laufender `npm run dev` auf Port
3005 bleiben unberührt. Voraussetzung ist Google Chrome am üblichen Platz (sonst den Pfad
in der Umgebungsvariablen `CHROME_PATH` hinterlegen).

- Für jede Person öffnet der Test ein eigenes unsichtbares Chrome-Fenster und bedient die
  Seite wie ein Mensch: klicken, tippen, Fenstergröße ändern.
- Kamera, Mikrofon und Bildschirm sind Kunstbilder: ein gezeichnetes Kamerabild, ein
  Ton, der auf Wunsch anschlägt (für die Mikrofon-Anzeige), eine Folie als geteilter
  Bildschirm. Die echten Geräte deines Rechners werden nie angesprochen, und es bleibt
  stumm.
- Tasten kommen als echte Tastendrücke an der Seite an, auch mit Strg und Umschalt.
- Die Zwischenablage und das Vollbild sind im Test nachgebildet: Der Test soll nichts in
  deiner Zwischenablage überschreiben, und der fensterlose Test-Browser zeigt kein
  echtes Vollbild (er verweigert es). Geprüft ist bei beidem der Ablauf in der Seite.
- Geprüft wird an dem, was herauskommt: an dem Bild, das die andere Seite empfängt, am
  Ton, an der Liste auf dem Meeting-Server, am Protokoll, an den Maßen auf dem Bildschirm.

| Gruppe | prüft unter anderem |
|---|---|
| Einstiegsseite | Zahl eintippen und einfügen, jede Ablehnung mit ihrer Erklärung, die Adressen, den Punkt mit dem Zustand des Meetings (grün, rot mit Anfangszeit, grau), den Wechsel auf grün von selbst, die Begrenzung bei zu vielen verschiedenen Zahlen, das Laden über eine gedrosselte Leitung (gesperrte Schaltfläche, kein Neuladen durch Enter, das Getippte bleibt) |
| Meeting-Raum | Ton und Bild in beide Richtungen, Mikrofon und Kamera aus und an, Bildschirm teilen mit Ton (beenden per Schaltfläche und über die Browser-Leiste), Vollbild des geteilten Bilds, Chat, Tastaturkürzel, die Rückfrage vor dem Verlassen, den Hinweis wenn man allein im Raum ist, Wiederkommen, Seite neu laden. Dazu am Bildschirm ausgerechnet, ob weiße Schrift auf den Schaltflächen lesbar ist (mindestens 4,5 : 1) |
| Geräte und Hintergrund | Gerätefenster und die Mikrofon-Anzeige (still, nimmt auf, ausgeschaltet, kein Mikrofon), verweigerte und nachträglich gegebene Freigabe, Weichzeichner, Hintergrundbilder, eigenes Bild. Gemessen wird an dem Bild, das die anderen empfangen: Wird der Hintergrund weich bzw. ersetzt, bleibt die Person stehen? Dazu die Erkennung selbst: Welche Stufe sie rechnet, wie lange sie je Bild braucht, und dass sie beim Versagen das Kamerabild nicht weiterreicht, sondern ein Hinweisband zeigt. Und der Standardfilter auf einem Rechner ohne Grafikkarte: Hinweis beim Beitritt und im Fenster, Wechsel auf einen anderen Filter. Und dass beim Beitritt, beim Wiedereinschalten der Kamera, auf langsamer Leitung und bei fehlenden Dateien nie das rohe Kamerabild hinausgeht |
| Verbindung | die Verbindungsanzeige in allen vier Farben, Ausfall und Neustart des Meeting-Servers, Wiederbeitritt, das Abbrechen während des Verbindungsaufbaus (es bleibt niemand stumm im Raum), volles Meeting, Beenden durch die Verwaltung, Zeitablauf |
| Qualitätsstufen | Kamera und geteilter Bildschirm kommen mit mehreren Größen beim Meeting-Server an; ein kleines Fenster bekommt die kleine Stufe, ein großes die große, und der Wechsel unterbricht nichts |
| Verwaltung | Anmeldung, die Versionsangabe auf der Anmeldung und im Dashboard, anlegen, Link, Belegung, Zeitraum ändern (die Person im Raum sieht das neue Ende), beenden, beendete ausblenden, abmelden und in derselben Seite wieder anmelden, auch in Handygröße; das Kopier-Symbol in jeder Zeile; „Meeting öffnen" und die Zahl als Link; wer vor dem Anfang anklopfte; die Liste im halb breiten Fenster; die Wartezeit nach drei falschen Anmeldungen mit Countdown an der Schaltfläche |
| Anordnung am Bildschirm | 1 bis 5 Personen in elf Fenstergrößen vom Handy bis zum großen Bildschirm, ohne und mit geteiltem Bildschirm: nichts ragt über die Bühne. Dasselbe mit 20 Personen in einem vollen Meeting. Dazu das Handy hochkant und quer, allein im Raum |

Kommt im Browser eine Meldung an, steht im Lauf-Ordner (siehe unten) in
`meldungen-im-browser.json` auch, in welcher Gruppe und zu welcher Uhrzeit sie
auftrat.

Am Ende steht `ALLES BESTANDEN: n von n Prüfungen`. Sonst `FEHLGESCHLAGEN`, und darunter
der Ordner mit den Protokollen des Laufs: `server.log`, `livekit.log` und, wenn im
Browser Meldungen auftraten, `meldungen-im-browser.json` mit ihrem Wortlaut.

- Nur eine Gruppe laufen lassen, etwa beim Suchen: `node test/e2e/run.mjs --nur=Verwaltung`.
  Die Gruppen heißen Einstiegsseite, Meeting-Raum, Geräte und Hintergrund, Verbindung,
  Qualitätsstufen, Verwaltung und Anordnung am Bildschirm. Nach Änderungen am Quelltext
  der Seiten vorher `npm run build`.
- Die Hintergrund-Erkennung rechnet im Test immer mit der schwachen Stufe (MediaPipe), egal
  welche Grafikkarte der Rechner hat: So rechnet jeder Rechner den Lauf gleich. Die starke
  Stufe (MODNet) prüft `npm run test:e2e -- --starke-karte`: Er schickt die Test-Browser auf
  die leistungsstarke Grafikkarte und zwingt die Erkennung zu MODNet. Auf einem Rechner
  ohne solche Karte wird dieser Lauf vermutlich fehlschlagen (MODNet braucht auf der kleinen
  AMD-Einheit über eine Sekunde je Bild), das sagt dann nichts über das Programm.
- Die Bilder dieser Anleitung nimmt `npm run test:bilder` alle in einem Lauf neu auf, mit der
  schwachen Stufe der Erkennung. Das Bild „Zweite Person mit Hintergrund" stammt aus einem Lauf
  mit `--starke-karte` (`node test/e2e/run.mjs --bilder --starke-karte`): Er zeichnet viele
  Pixel um genau eine Farbstufe anders, ohne dass man es sieht; nimm aus ihm nur die zwei
  Hintergrund-Bilder. Vor jedem Bild wartet das Skript 450 Millisekunden, damit die Übergänge
  der Oberfläche (0,3 Sekunden, etwa der Leuchtrahmen eines Eingabefelds) fertig sind.
- Ein zweiter Lauf, während schon einer läuft, endet sofort mit einem Hinweis und fasst
  nichts an (beide brauchen dieselben Ports).
- Der Test beendet seine Chrome-Fenster selbst. Bricht er ab, entfernt der nächste Lauf
  die Reste. Erkennt werden sie an ihrem Profilordner, nie am Namen `chrome.exe`: dein
  eigenes Chrome läuft weiter.
- Was die Tests nicht abdecken, steht unter [Noch nicht geprüft](#noch-nicht-geprüft).

## Bedienung

### Meeting anlegen (Verwaltung)

![Anmeldung der Verwaltung](bilder/verwaltung-anmeldung.png)

1. `https://meet.tnickel-ki.de/admin` öffnen und mit Benutzername und Passwort anmelden.
2. Links unter „Neues Meeting": Titel (optional), „Von" und „Bis" eintragen. Voreingestellt
   ist der Zeitraum von jetzt (auf die Minute gerundet) bis in einer Stunde, das Meeting
   läuft dann sofort.
3. „Meeting anlegen" drücken. Darunter erscheint das Ergebnis: die Zahl, der Zeitraum
   und der Link. „Meeting öffnen" öffnet die Einstiegsseite des Meetings in einem neuen
   Tab: Dort gibst du deinen Namen ein und trittst bei, die Verwaltung bleibt offen. Die
   Adresse darüber ist ebenfalls ein Link dorthin. „Link kopieren" legt den Link in die
   Zwischenablage, ihn schickst du den anderen.
4. Rechts unter „Alle Meetings" steht die Liste mit Status (läuft, geplant, beendet),
   Teilnehmerzahl und den Schaltflächen „Zeitraum" und „Beenden". Bei jedem laufenden
   oder geplanten Meeting ist die Zahl ein Link: Ein Klick darauf öffnet das Meeting,
   wie „Meeting öffnen". Daneben sitzt ein Kopier-Symbol: Es legt den Link in die
   Zwischenablage, auch noch nach Tagen, wenn du nachträglich jemanden einlädst. Bei
   einem beendeten Meeting steht die Zahl als Text, ohne Link.

![Verwaltung mit angelegtem Meeting](bilder/verwaltung.png)

- **Permanentes Meeting** (Häkchen im Formular): Es hat keinen Zeitraum, ist sofort offen
  und läuft nie ab. Seine Zahl hat 8 Stellen statt 6. In der Liste steht „Permanent" statt
  des Zeitraums. „Beenden" löst es endgültig auf, die Zahl gilt danach nicht mehr. Solange
  niemand drin ist, gibt es keinen Raum auf dem Meeting-Server, es kostet also keine
  Rechenzeit.
- **Ist die Zeit um und noch jemand drin,** läuft das Meeting weiter, und es können auch
  noch Leute dazukommen. In der Liste steht dann „Zeit um, läuft weiter". Eine Minute,
  nachdem der Letzte gegangen ist, endet es. Sofort trennen lässt es sich mit „Beenden".
- Der Titel ist nur in der Verwaltung sichtbar, Gäste sehen ihn nie.
- **Wer vor dem Anfang anklopfte:** Hat jemand versucht beizutreten, bevor das Meeting
  begann, steht bei diesem Meeting unter der Zahl eine gelbe Zeile: „Vor Beginn versucht:
  Anna Schmidt (2×, zuletzt 18:49 Uhr), Lena Schneider (18:49 Uhr)". Sie bleibt stehen,
  auch wenn das Meeting inzwischen läuft oder vorbei ist, und verschwindet mit dem
  Meeting. Es stehen höchstens zehn Namen darin, in der Reihenfolge des ersten Versuchs;
  waren es mehr Personen, steht am Ende, wie viele Versuche es insgesamt waren. So siehst
  du, wen du erwarten kannst, wenn du später beginnst als geplant. Dieselben Versuche
  stehen im Protokoll des Servers (siehe [Protokoll lesen](#protokoll-lesen)).
- Wie Datum und Uhrzeit im Formular aussehen, bestimmt die Spracheinstellung des Browsers.
- **Zeitraum ändern** („Zeitraum" in der Zeile): ein Fenster zeigt „Von" und „Bis".
  - Bei einem laufenden Meeting lässt sich das Ende verschieben; sein Anfang steht
    fest, denn die Leute sitzen schon drin.
  - Ein geplantes lässt sich frei verlegen.
  - Ein abgelaufenes lässt sich mit einem neuen Zeitraum wieder öffnen.
  - Die Personen im Raum sehen ein neues Ende sofort in der Kopfzeile, ohne etwas zu tun.
  - Was du mit „Beenden" beendet hast, bleibt beendet: Dort gibt es keine Schaltfläche
    mehr.
- **Beendete ausblenden** (Häkchen über der Liste, standardmäßig an): Beendete Meetings
  stehen nicht mehr in der Liste. Häkchen herausnehmen, um sie zu sehen. Nach 30 Tagen
  verschwinden sie ganz.
- **Dreimal falsch angemeldet, muss kurz gewartet werden:** 30 Sekunden, und jeder
  weitere Fehler verdoppelt die Wartezeit (1, 2, 4, 8, höchstens 15 Minuten). Die
  Schaltfläche zeigt die Zeit an und ist bis dahin gesperrt. Das schützt davor, dass
  jemand das Passwort ausprobiert (siehe [Sicherheit](#sicherheit)). Eine Stunde ohne
  Fehler oder eine richtige Anmeldung stellt alles auf Anfang.
- Die Liste lädt sich von selbst neu: alle 10 Sekunden, solange ein Meeting läuft oder
  in weniger als zwei Minuten beginnt, sonst jede Minute.
- „Beenden" fragt kurz nach und trennt dann sofort alle Teilnehmer.
- Die Anmeldung gilt 8 Stunden. „Abmelden" sitzt oben rechts.
- **Welche Version läuft:** Auf der Anmeldung steht es unter „Zur Einstiegsseite", im
  Dashboard rechts oben neben „Abmelden": „Meet 0.3.0 · Stand 1a2b3c4". Die erste Zahl
  ist die Versionsnummer, der Rest die Nummer des Commits, aus dem das Paket geschnürt
  wurde (siehe [Versionsnummer](#versionsnummer)). So siehst du ohne Suche, ob auf dem
  Server die Fassung läuft, die du eingespielt haben willst.
- Am Handy steht alles untereinander, und die Liste zeigt jedes Meeting als eigenen
  Block mit „Beenden" rechts daneben. Ebenso in Fenstern unter etwa 1200 Pixel Breite
  (etwa ein halber Bildschirm): Dort passt die Tabelle nicht in ihre Karte, und „Beenden"
  läge sonst hinter einer Bildlaufleiste. Die gelbe Zeile mit den Wartenden bekommt dort
  eine eigene Zeile über die ganze Breite, unter den Schaltflächen.

### Ins Meeting einsteigen (Gäste)

![Einstiegsseite](bilder/einstieg.png)

1. Den Link öffnen, zum Beispiel `https://meet.tnickel-ki.de/269382`. Wer nur die Zahl
   hat, öffnet `https://meet.tnickel-ki.de` und tippt sie ein.
2. Namen eingeben, „Teilnehmen" drücken.
3. Der Browser fragt nach Kamera und Mikrofon: beides erlauben.

Die Zahl lässt sich auch einfügen, mit Leerzeichen („483 921") oder mit Text davor
(„Zahl: 123456"): die Seite übernimmt daraus die Ziffern.

**Der Punkt unter der Überschrift sagt sofort, wie es um das Meeting steht**, ohne
„Teilnehmen" zu drücken:

| Punkt | Was dort steht | Bedeutung |
|---|---|---|
| grün | „Das Meeting ist geöffnet." | „Teilnehmen" führt hinein |
| rot | „Das Meeting beginnt am So., 13.12., 20:24 Uhr." | Es hat noch nicht begonnen. Die Uhrzeit ist der geplante Anfang |
| grau | „Dieses Meeting ist beendet." | Es ist vorbei |
| grau | „Kein Meeting mit dieser Zahl gefunden." | Zu der Zahl gibt es kein Meeting |

Die Zeile erscheint, sobald sechs oder acht Ziffern im Feld stehen, beim Öffnen eines Links also
sofort. Die Seite fragt den Zustand danach alle 15 Sekunden neu ab, solange sie offen
und im Vordergrund ist, und nach jedem abgelehnten Versuch: Wer auf der Seite wartet,
sieht den Punkt von selbst auf grün wechseln, sobald das Meeting beginnt. Am Handy quer
weicht dafür der Einleitungssatz über der Zeile, damit „Teilnehmen" im Bild bleibt.
Kommt der Server auf die Abfrage nicht zurück, bleibt stehen, was zuletzt galt.

Bis das Programm der Seite geladen ist, bleibt „Teilnehmen" grau, und es steht darunter,
dass die Seite noch lädt. Name und Zahl kann man schon eintippen; wird die Schaltfläche
nach längerem Warten nicht frei, die Seite einmal neu laden. Früher lud jeder Klick vorher
die Seite neu. Auf einer sehr langsamen Leitung – am 13.12.2026 über ein VPN mit 2 bis
4 KB in der Sekunde – begann der Download damit jedes Mal von vorn, und niemand kam
hinein. nginx liefert die Programmdatei außerdem gepackt aus (654 KB werden zu rund 180 KB).

Wer die Freigabe ablehnt, kommt trotzdem ins Meeting, nur ohne Bild und Ton, und sieht
oben einen Hinweis mit „Erneut versuchen". Nach der Freigabe im Browser (Schloss-Symbol
in der Adresszeile) reicht ein Druck darauf: Bild und Ton kommen an, der Hinweis
verschwindet. Der Name wird im Browser gemerkt und beim nächsten Mal schon eingetragen.

Was Gäste zu sehen bekommen: wer sonst da ist, und nichts aus der Verwaltung. Vor dem
Anfang steht dort, wann das Meeting beginnt; nach dem Ende „Dieses Meeting ist beendet".

### Im Meeting

![Meeting-Raum mit zwei Personen](bilder/meeting-raum.png)

*Anna und Lena sind mit KI erzeugte Personen. Für die Bilder dieser Anleitung kam ihr Foto statt der gezeichneten Testfigur in die Kamera; ein Lauf von `npm run test:bilder` zeigt wieder die gezeichneten Figuren.*

Oben stehen die Meeting-Zahl, wann das Meeting endet („14:00 Uhr · noch 59 min"), wie gut
deine eigene Verbindung ist (siehe [Verbindungsanzeige](#verbindungsanzeige)) und wie
viele Personen drin sind. In den letzten fünf Minuten färbt sich die Restzeit, danach
steht dort „läuft weiter". Bei einem permanenten Meeting steht „Permanentes Meeting". Dein
eigenes Bild siehst du gespiegelt wie im Badezimmer, die anderen sehen es richtig herum;
an deiner Kachel steht deshalb das Schild „Du". In Fenstern unter 960 Pixel Breite zeigen
die Schaltflächen nur ihr Symbol; Daraufzeigen mit der Maus nennt den Namen.

| Schaltfläche | Wirkung |
|---|---|
| **Mikrofon** | schaltet das Mikrofon ein und aus. Aus erkennt man an Rot und „Mikrofon aus" |
| **Kamera** | schaltet die Kamera ein und aus. Aus erkennt man an Rot und „Kamera aus" |
| **Hintergrund** | wählt, was hinter dir zu sehen ist: Weichzeichner, Hintergrundbild oder eigenes Bild. Hervorgehoben, solange ein Hintergrund aktiv ist |
| **Bildschirm teilen** | der Browser fragt, welches Fenster, welcher Tab oder welcher Bildschirm geteilt wird, und ob der Ton mitgeht („Auch Systemaudio teilen" oder „Tab-Audio teilen", je nach Browser). Ton ist nötig, wenn andere ein Video oder einen Anruf hören sollen. Danach heißt die Schaltfläche „Teilen beenden". Beenden geht auch über die Leiste des Browsers. **Vollbild:** die Schaltfläche oben rechts im geteilten Bild oder ein Doppelklick aufs Bild. Esc oder dieselbe Schaltfläche beendet das Vollbild |
| **Chat** | Textnachrichten an alle im Meeting. Bei geschlossenem Chat zeigt ein Zähler an der Schaltfläche neue Nachrichten |
| **Geräte** | Kamera, Mikrofon oder Lautsprecher wechseln, sofort wirksam. Darunter zeigt ein Balkenfeld, ob das Mikrofon gerade etwas aufnimmt („Das Mikrofon nimmt etwas auf" oder „ist still"); ist es aus, steht das da und „Einschalten" schaltet es an. Fehlt die Auswahl des Lautsprechers, kann der Browser das nicht |
| **Verlassen** | fragt zuerst nach („Meeting verlassen?"). „Bleiben" oder Esc schließt die Frage, „Verlassen" kehrt zur Einstiegsseite zurück. So wirft kein versehentlicher Tipp aus dem Meeting |

![Chat im Meeting](bilder/meeting-chat.png)

Der Chat geht immer an alle. Er bleibt, solange das Meeting besteht: Wer es verlässt und
wiederkommt, findet ihn wieder vor, auch wenn zwischendurch niemand drin war. Auch wer neu
dazukommt, sieht, was vorher geschrieben wurde (höchstens die letzten 500 Nachrichten). Mit
dem Ende des Meetings ist er weg.

**Vertippt?** Das x an einer eigenen Nachricht entfernt sie, bei allen und ohne Rückfrage.
Das geht im Meeting und im Vorabchat, aber nur in dem Browser, in dem sie geschrieben wurde.

**Vorabchat bei permanenten Meetings:** Bei einem permanenten Meeting steht der Chat schon
auf der Einstiegsseite, am Computer rechts neben der Karte mit Name und Zahl, am Handy
darunter. Wer den Link oder die Zahl hat, liest dort, was geschrieben wurde,
und hinterlässt selbst eine Nachricht, ohne dem Meeting beizutreten und ohne dass jemand
darin ist. Dazu muss nur der Name eingetragen sein. Im Meeting ist es derselbe Chat: Das
vorab Geschriebene steht schon da, und was im Meeting geschrieben wird, bleibt danach auf
der Einstiegsseite stehen. Wer gerade im Meeting ist, sieht eine draußen geschriebene
Nachricht sofort; die Einstiegsseite holt Neues alle 15 Sekunden. In der Verwaltung steht
bei dem Meeting, wie viele Nachrichten es gibt und von wem und wann die letzte kam.

Die Nachrichten liegen auf dem Server, die neuesten 500 je Meeting. Lesen kann sie jeder,
der die Meeting-Zahl kennt. Mit dem Ende des Meetings werden sie gelöscht, bei permanenten
also mit „Beenden" in der Verwaltung.

**Allein im Raum:** Bis jemand dazukommt, steht unter dem Bild „Du bist noch allein im
Raum. Andere treten mit diesem Link bei:". „Link kopieren" legt den Einladungslink in die
Zwischenablage, ebenso ein Klick auf die Meeting-Zahl oben. Kann der Browser nicht
kopieren, steht der Link im Hinweis zum Abschreiben.

**Tastaturkürzel** gibt es nur am Computer, nicht am Handy:

| Tasten | Wirkung |
|---|---|
| Strg + D | Mikrofon ein und aus |
| Strg + E | Kamera ein und aus |
| Strg + Umschalt + B | Bildschirm teilen und beenden |
| Strg + Umschalt + C | Chat öffnen und schließen |
| Strg + Umschalt + F | geteilten Bildschirm im Vollbild und zurück |
| Strg + Umschalt + V | Meeting verlassen (mit der Rückfrage) |
| ? (Umschalt und /) | diese Übersicht öffnen und schließen. Sie steht auch im Gerätefenster |

Am Mac steht ⌘ statt Strg. Die Hinweise beim Daraufzeigen nennen das Kürzel mit. Während
du im Chat schreibst, gilt nur das Kürzel des Chats; ist ein Fenster offen, gilt keines.

### Verbindungsanzeige

In der Kopfzeile, zwischen Restzeit und Personenzahl, steht wie gut **deine** Verbindung
zum Meeting-Server ist: die Antwortzeit in Millisekunden, daneben vier Balken in einer
Farbe.

| Farbe | Antwortzeit | Paketverlust | Bedeutung |
|---|---|---|---|
| 🟢 grün | bis 150 ms | bis 1 % | gut, nichts zu merken |
| 🟡 gelb | bis 300 ms | bis 3 % | noch gut, eine leichte Verzögerung im Gespräch |
| 🟠 orange | bis 600 ms | bis 8 % | eingeschränkt: Ton und Bild können stocken |
| 🔴 rot | mehr als 600 ms | mehr als 8 % | schlecht: mit Unterbrechungen rechnen |

Es gilt der schlechteste der beiden Werte. Schätzt außerdem der Meeting-Server die
Verbindung als schlecht ein, wird die Anzeige rot, egal was die Zahl sagt.

- Gemessen wird alle zwei Sekunden die Leitung, über die dein Ton und dein Bild laufen,
  also der Weg von deinem Gerät zum Server. Ein einzelner Ausreißer wechselt die Farbe
  nicht sofort, die Werte sind geglättet.
- Fließt gerade weder Ton noch Bild (du bist allein im Raum und hast Kamera und Mikrofon
  aus), schätzt die Seite die Verbindung über die Antwortzeit der Webseite.
- Am Rechner zeigt Daraufzeigen mit der Maus die Werte und woher sie kommen, zum Beispiel
  „Verbindung noch gut. Antwortzeit 240 ms, Paketverlust 0,3 %. Gemessen an der Leitung
  für Ton und Bild." Derselbe Text steht für Vorlesegeräte bereit.
- Steht ein Strich („–") und die Balken sind rot, ist die Verbindung unterbrochen. Die
  Seite versucht dann, sie von selbst wiederherzustellen (siehe
  [Was bei Störungen passiert](#was-bei-störungen-passiert)).
- Die Anzeige sagt nur etwas über **deine** Leitung. Zeigt sie bei dir Orange oder Rot,
  hilft meist ein anderer Platz (näher am Router) oder ein anderer Weg ins Internet (WLAN
  statt Mobilfunk oder umgekehrt). Weniger Bild braucht weniger Leitung: Kamera aus
  entlastet die Verbindung.

### Bildqualität bei schwacher Verbindung

Dafür musst du nichts einstellen: Das Bild passt sich von selbst an. Deine Kamera wird
nämlich nicht in einer Größe losgeschickt, sondern in mehreren zugleich („Stufen"
genannt), und der Meeting-Server gibt jeder Person genau die Stufe, die zu ihr passt.

| Was | Stufen, die gesendet werden (je Stufe höchstens diese Datenmenge) |
|---|---|
| Webcam mit 720p | 320 × 180 (150 kbit/s), 640 × 360 (450 kbit/s), 1280 × 720 (1,7 Mbit/s) |
| Kamera mit 640 × 360 | 320 × 180 (150 kbit/s), 640 × 360 (450 kbit/s) |
| Geteilter Bildschirm mit 720p | 640 × 360, 1280 × 720 |

Wann bekommt jemand welche Stufe:

- **Nach der Größe der Kachel.** Kleine Kachel, kleine Stufe – etwa in der Reihe neben
  einem geteilten Bildschirm. Große Kachel, große Stufe. Gemessen: 228 px breit →
  320 × 180, 618 px breit → 640 × 360, 938 px breit → 1280 × 720. Der Wechsel dauert
  wenige Sekunden und unterbricht nichts.
- **Was niemand braucht, wird gar nicht gesendet.** Sind alle Kacheln klein, sendet die
  Kamera nur die kleine Stufe. Das spart Rechenleistung und Upload beim Sender. Im Test:
  Bens Fenster war klein, da sendete Anna nur 320 × 180.
- **Wird die Leitung einer Person knapp,** gibt der Meeting-Server ihr von selbst die
  nächstkleinere Stufe und stellt später wieder zurück. Das ist in LiveKit eingebaut und
  eingeschaltet; im Test lässt es sich nicht auslösen (siehe
  [Noch nicht geprüft](#noch-nicht-geprüft)).
- **Hat der Sender selbst zu wenig Upload,** werden seine großen Stufen zuerst ruckelig
  statt kleiner. Nach etwa einer halben Minute stellt der Server die Zuschauer auf die
  kleinere, flüssig laufende Stufe um. Entspannt sich die Leitung, kommen die großen
  Stufen zurück. Gemessen mit einer künstlich gedrosselten Kamera; dass die Leitung
  knapp ist, stellt der Browser von selbst fest.
- **Der geteilte Bildschirm verhält sich umgekehrt:** Er bleibt scharf, damit Text lesbar
  bleibt, und wird bei Last zuerst langsamer.

Die Verbindungsanzeige misst Antwortzeit und Paketverlust, nicht wie viel Daten durch
die Leitung passen. Sie sagt deshalb nur etwas über **deine** Leitung: Zeigt sie bei
dir Grün und das Bild der anderen ist trotzdem klein oder ruckelig, liegt es daran,
dass deren Kachel bei dir klein ist, oder an deren Leitung.

### Am Handy

Es ist dieselbe Seite; sie richtet sich selbst nach Höhe und Breite des Bildschirms. Die
Leiste unten zeigt am Handy nur Symbole, in derselben Reihenfolge: Mikrofon, Kamera,
Hintergrund, Bildschirm teilen, Chat, Geräte, Verlassen.

![Meeting-Raum am Handy](bilder/meeting-raum-handy.png)

| Lage | Anordnung |
|---|---|
| Hochkant | die Kamerabilder untereinander, in voller Breite. Bei fünf Personen auf breiteren Handys zwei nebeneinander, bei zwanzig drei |
| Quer | in ein bis zwei Reihen, so groß wie Platz ist; bei fünf Personen meist drei oben, zwei unten. „Verlassen" bleibt sichtbar |
| Quer, jemand teilt seinen Bildschirm | das geteilte Bild links, so groß wie möglich; die Kamerabilder rechts daneben in ein bis drei Spalten, auch zu fünft vollständig sichtbar |
| Hochkant, jemand teilt seinen Bildschirm | das geteilte Bild oben, die Kamerabilder klein darunter |

Die Seite rechnet für jedes Fenster neu aus, wie die Kamerabilder am größten werden und
trotzdem alle vollständig auf den Bildschirm passen. Nach jeder Änderung des Fensters
(Drehen, ein- oder ausgeblendete Adresszeile) rechnet sie sofort und bis zu einer Sekunde
später noch zweimal nach, damit kein Zwischenstand stehen bleibt. Das wurde für 1 bis 5
Personen und für 20 in elf Fenstergrößen vom kleinen Handy bis zum großen Bildschirm
ausgemessen, ohne und mit geteiltem Bildschirm. Zu zwanzigst sind die Kacheln am Handy
klein (rund 100 × 55), passen aber alle ohne Rollen auf den Bildschirm.

- Einen geteilten Bildschirm am Handy anschauen geht quer besser als hochkant.
- Die Kopfzeile zeigt auf schmalen Bildschirmen (bis 720 Pixel breit) das Ende nur als
  „bis 14:00": das Wort „Meeting" und die Uhrzeit mit Restzeit weichen, so bleibt alles
  in einer Zeile, auch bei 320 Pixel Breite. Ist die Zeit um, steht
  dort „läuft weiter", bei einem permanenten Meeting „permanent".
- Der Chat legt sich über die ganze Breite der Bühne; die Leiste unten bleibt frei.
- Einstieg und Anmeldung passen im Querformat (Fenster bis 540 Pixel hoch) ohne Blättern
  auf den Bildschirm, auch mit einem Hinweis wie „Kein Meeting mit dieser Zahl gefunden."
  und mit der Zeile zum Zustand des Meetings (dafür weicht dort der Einleitungssatz).
- Die Schaltflächen (Leiste, Schließen-Kreuze, „Beenden" in der Verwaltung) sind am Handy
  mindestens 44 Pixel groß, genug für einen Daumen. Ebenso die Meeting-Zahl oben und
  „Link kopieren", wenn man allein im Raum ist.
- Bist du allein im Raum, steht der Hinweis mit „Link kopieren" als Leiste zwischen Bild
  und Bedienung; im Querformat bleibt sie flach.
- Tastaturkürzel gibt es am Handy nicht, und die Hinweise beim Daraufzeigen nennen keine.
- Der Hinweis bei gesperrter Kamera oder Mikrofon steht am Handy über mehrere Zeilen, die
  Schaltfläche darunter.
- Fehlt „Bildschirm teilen", kann dieser Browser keinen Bildschirm freigeben.
- Findet der Browser kein Gerät für die Liste unter „Geräte", steht dort „Automatisch".

### Hintergrund

Jeder Teilnehmer wählt selbst, was hinter ihm zu sehen ist. Die Schaltfläche
„Hintergrund" sitzt in der Leiste unten, am Handy als Symbol.

![Auswahl des Hintergrunds](bilder/hintergrund-auswahl.png)

| Auswahl | Wirkung |
|---|---|
| **Ohne** | das echte Kamerabild |
| **Weichzeichner** | der Hintergrund wird unscharf. Gut, wenn man nicht zeigen will, wo man sitzt |
| **Studio, Polarlicht, Sonnenuntergang, Ozean, Wald, Weltraum** | fertige Hintergrundbilder |
| **Eigenes Bild** | ein Bild vom eigenen Gerät, zum Beispiel ein Firmenlogo. Die Kachel öffnet die Dateiauswahl. Ist das eigene Bild schon gewählt, öffnet ein weiteres Antippen die Auswahl für ein anderes |

![Zweite Person mit Hintergrund](bilder/meeting-hintergrund.png)

*Dieses Bild ist mit der starken Stufe der Erkennung aufgenommen; die schwache zeichnet die
Ränder und feine Haare grober.*

Die Wahl wird im Browser gemerkt und gilt beim nächsten Meeting wieder. Ein eigenes
Bild wird auf höchstens 1280 Pixel verkleinert und nur im eigenen Browser gespeichert,
nicht auf dem Server.

**Die Kamera geht erst an, wenn der Hintergrund läuft** (seit 0.14.1): beim Beitritt und jedes Mal,
wenn man die Kamera wieder einschaltet. Vorher sahen die anderen so lange den echten Raum. Dauert es
länger als einen Moment, vor allem beim ersten Mal, steht oben „Dein Hintergrund wird geladen,
danach geht deine Kamera an". Das Mikrofon geht sofort an, die anderen sehen so lange den
Anfangsbuchstaben. Wer nicht warten will, drückt „Kamera ohne Hintergrund". Lässt sich der
Hintergrund gar nicht einrichten, bleibt die Kamera aus, mit demselben Knopf. Einzige Ausnahme: Reicht
die Grafikkarte für den Filter „Standard" nicht, geht die Kamera ohne Hintergrund an, mit Hinweis.

Jede Wahl gilt sofort. Das Fenster schließt über „Übernehmen und schließen", das Kreuz, einen
Klick daneben oder Esc. Kopf und Fuß des Fensters bleiben stehen, nur der Inhalt dazwischen
rollt.

So funktioniert es: Der Browser der jeweiligen Person erkennt sie vor der Kamera und
ersetzt dahinter alles. Die anderen bekommen nur das fertige Videosignal, ihre Geräte
haben damit keine Arbeit.

**Welcher Filter rechnet:** Oben im Fenster steht „Filter". Vorgabe ist seit 0.14.0 **„Standard
(Robust Video Matting)"**:

1. Der Browser misst die Grafikkarte mit einem Kurztest, wenige Millisekunden lang. Erst wenn sie
   ihn besteht, lädt er die rund 37 MB von Robust Video Matting.
2. Dann rechnet er sieben leere Bilder damit. Braucht eines im Mittel höchstens 25 Millisekunden,
   läuft der Filter.
3. Reicht es nicht, oder fehlt die Grafikkarte, läuft **kein** Hintergrund, und **die anderen sehen
   den echten Raum**. Wer einen Hintergrund gewählt hatte, erfährt das bei jedem Beitritt in einem
   Hinweisband mit dem Knopf „Filter wählen". Im Fenster steht, welche Karte zu schwach ist und was
   hilft.

Alle anderen Filter lassen sich auch dann von Hand wählen, etwa „LiteMatte", das nur den Prozessor
braucht. Der gewünschte Hintergrund kommt damit gleich zurück. Wer schon vor 0.14.0 einen Filter von
Hand gewählt hatte, behält ihn.

Die eigene Erkennung von Meet gibt es in drei Stufen. Bei „Automatisch" misst der Browser, was der
Rechner schafft, und wählt eine davon:

| Stufe | Wann bei „Automatisch" | Erkennung | Besonderheiten |
|---|---|---|---|
| **Klein** (`mediapipe`) | nur ohne Grafikkarte, oder wenn die mittlere Stufe zu langsam ist | das kleine Modell von MediaPipe auf dem Prozessor (rund 10,7 MB) | läuft überall; die Ränder sind gröber |
| **Fein** (`mediapipe-fein`, seit 0.8.0) | auf jeder echten Grafikkarte, auch der kleinen im Prozessor: auf den meisten Rechnern | das große Modell von MediaPipe, gerechnet auf der Grafikkarte über WebGL2 (zusammen rund 26 MB) | saubere Umrisse an Kopf, Haaren und Schultern |
| **Stark** (`modnet-gross`, `modnet-klein`) | schnelle Grafikkarte (RTX 4070: 34 ms je Bild); auf einer mittelstarken in verkleinerter Größe | MODNet auf der Grafikkarte (WebGPU); zusammen rund 48,9 MB, gepackt 29,5 MB | feine Haare und Kanten |

Die beiden Stufen von MediaPipe rechnen nur mit 256 × 256 Pixeln. Seit 0.8.0 bekommen sie
darum den Ausschnitt um die Person statt des ganzen Bilds; alle 20 Bilder prüft ein Blick auf
das ganze Bild, ob jemand dazugekommen ist. Die feine Stufe rechnet zusätzlich das kleine
Modell und mittelt beide, denn sie irren sich selten an derselben Stelle.

**Gegen das Flimmern** (seit 0.8.0) geht die Erkennung davon aus, dass die Person ungefähr
sitzen bleibt:

- Sie merkt sich den Umriss und das Kamerabild, zu dem er gehört. Wo sich das Bild nicht
  ändert, gilt der gemerkte Umriss, auch wenn das Modell schwankt. Wo sich etwas bewegt, wird er
  sofort nachgeführt.
- Mitten in der Person wird langsamer gelöscht als ergänzt: lieber kurz ein Stück Raum als ein
  Loch im Körper.
- Bricht die erkannte Fläche von einem Bild zum nächsten auf weniger als die Hälfte ein, ist das
  ein Aussetzer des Modells. Dann gilt bis zu 20 Bilder lang das letzte gute Ergebnis. **Folge:**
  Wer schnell aus dem Bild geht, hinterlässt für bis zu zwei Drittel einer Sekunde seinen
  Umriss, darin ist der echte Raum zu sehen.

Den Feinschliff teilen sich alle Stufen: Die Kante wird aus den Farben des Kamerabilds
nachgezogen (nur MediaPipe; MODNet liefert sie schon genauer), und der alte Hintergrund wird aus
den Randpixeln herausgerechnet (kein heller Saum). Wird der Motor bei „Automatisch" im Lauf zu
langsam, schaltet die Erkennung von selbst eine Stufe tiefer.

#### Feineinstellung

Unter den Kacheln klappt „Feineinstellung" auf: das eigene Bild, wie es die anderen sehen, was
gerade rechnet, und diese Regler. Sie wirken sofort und bleiben in diesem Browser gespeichert
(später sollen sie in die Verwaltung). Die Vorgaben sind am 01.01.2027 im Meeting
ausprobiert und festgelegt worden:

| Regler | Vorgabe | Wirkung |
|---|---|---|
| **Filter** | Standard | „Standard" nimmt Robust Video Matting, wenn die Grafikkarte reicht, sonst keinen Hintergrund. Sonst legt er die Stufe der eigenen Erkennung fest oder wählt eine der [fertigen Lösungen](#fertige-lösungen-zum-vergleichen); „Automatisch" wählt unter den eigenen Stufen nach Messung. Ein von Hand gewählter Filter schaltet nicht von selbst zurück |
| **Umriss festhalten** | 95 % | höher: weniger Flimmern; niedriger: der Umriss folgt schneller. Bei 0 % werden auch Aussetzer nicht überbrückt |
| **Auf Bewegung reagieren** | 22 % | höher: schon kleine Bewegungen führen den Umriss nach |
| **Im Zweifel zur Person** | 70 % | höher: von der Person fehlt nichts, dafür ist eher ein Stück Raum zu sehen |
| **Ballon um die Person** | 0 px | so viel Rand bleibt rund um die Person stehen (−10 bis 60) |
| **Weiche Kante** | 80 % | niedriger: harte Kante |
| **Stärke des Weichzeichners** | 12 | nur für „Weichzeichner" |

„Werte kopieren" legt die Einstellung samt Stufe und Rechenzeit in die Zwischenablage,
„Zurücksetzen" stellt die Vorgaben wieder her. Stehen alle Regler auf der Vorgabe, merkt sich der
Browser nichts: Ändern sich die Vorgaben mit einer neuen Version, gelten sie dort von selbst. Die
Vorgaben stehen in `TUNING` und `DEFAULT_STAGE` in `src/client/background.js`.

#### Fertige Lösungen zum Vergleichen

Seit 0.12.0 stehen unter „Filter" neben der eigenen Erkennung vier fertige, kostenlose Lösungen
aus dem Netz. Die Auswahl steht seit 0.12.2 fest oben im Fenster „Hintergrund". Umschalten geht
mitten im Meeting; dabei klappt das eigene Bild auf und zeigt gleich, was die anderen sehen. Jede bringt ihr eigenes Modell und ihre eigene Glättung mit, darum sind die Regler
grau; nur die Stärke des Weichzeichners gilt auch für sie (außer bei LiteMatte).

| Filter | Was es ist | Lädt einmalig | Braucht |
|---|---|---|---|
| **LiteMatte** (`litematte`) | kleines, neues Modell von discipulab (2026), merkt sich die Maske des vorigen Bilds | rund 5 MB | nur den Prozessor |
| **Robust Video Matting** (`rvm`) | Modell von ByteDance für Videos, mit Gedächtnis von Bild zu Bild | rund 37 MB | eine gute Grafikkarte mit WebGPU. Als „Standard" läuft es nur auf einer, die reicht; hier von Hand gewählt rechnet ohne sie der Prozessor, und es ruckelt. In der Anzeige steht, was von beiden rechnet |
| **LiveKit** (`livekit`) | der Filter, den LiveKit selbst anbietet: das kleine Modell von MediaPipe, auf der Grafikkarte zusammengesetzt | rund 11 MB | WebGL2 |
| **Twilio** (`twilio`) | der Filter aus der Videotelefonie von Twilio, das kleine Modell von Google | rund 3 MB | nur den Prozessor |

Alle vier rechnen im Browser, das Kamerabild geht an keinen fremden Dienst, und ihre Dateien
kommen vom eigenen Server. Lässt sich eine nicht laden, rechnet die Stufe „Klein", und ein Hinweis
sagt es; der Raum wird dabei nicht sichtbar. Herkunft und Lizenzen:
`public/hintergrund/QUELLEN.md`. Robust Video Matting steht unter der GPL 3.0: Auf dem eigenen
Server nutzen ist erlaubt; wer Meet samt dieser Modelldatei weitergibt, muss deren Bedingungen einhalten.

Gemessen am 01.01.2027 ohne Grafikkarte, mit dem eigenen Messstand an vier nachgestellten Szenen
wie unter „Gemessen" (Person sitzt; gleiche Maße, kleiner ist besser):

| Filter | fehlt | zu viel | Flimmern |
|---|---|---|---|
| Klein, mit den Vorgaben | 0,9 % | 1,4 % | 0,10 |
| LiteMatte | 4,0 % | 1,0 % | 1,77 |
| Robust Video Matting (Prozessor, kleinste Größe) | 5,5 % | 0,6 % | 1,92 |
| LiveKit | 2,4 % | 2,4 % | 0,02 |
| Twilio | 2,3 % | 1,9 % | 0,89 |

Der hohe Wert „fehlt" bei LiteMatte und Robust Video Matting stammt fast ganz aus einer Szene, in der
eine Person einen Helm im Arm hält: Beide lassen ihn weg. Ohne diese Szene sind es 1,4 und 1,2 %,
und LiteMatte flimmert dann gar nicht. Die Regler der eigenen Erkennung sind an diesen Szenen
entwickelt worden, das ist für sie ein Vorteil. Die Szenen sind bewegte Fotos; wie sich die Filter mit einer echten Kamera schlagen, zeigt erst das
Ausprobieren.

#### Gemessen

Am 01.01.2027 ohne Grafikkarte, mit den Vorgaben von 0.8.0 (Bewegung 50 %, Person 60 %), an vier nachgestellten Webcam-Szenen (1280 × 720, je 72 Bilder:
sitzen, hinüberlehnen, sitzen; Rauschen, schwankende Helligkeit, zwei davon dunkel). **Fehlt** und
**zu viel** sind Anteile der Personenfläche, **Flimmern** ist die Fläche, die von Bild zu Bild
sichtbar springt, in Promille der Personenfläche. Alles im Sitzen:

| Stufe | fehlt vorher | fehlt jetzt | zu viel vorher | zu viel jetzt | Flimmern vorher | Flimmern jetzt |
|---|---|---|---|---|---|---|
| Klein | 2,6 % | 0,6 % | 1,6 % | 0,8 % | 0,44 | 0,15 |
| Klein, mit Aussetzern des Modells | 16,7 % | 0,6 % | 1,4 % | 1,4 % | 14,7 | 0,14 |
| Fein | – | 0,8 % | – | 1,1 % | – | 0,12 |
| Stark | 1,9 % | 0,5 % | 0,5 % | 0,7 % | 0,43 | 0,16 |

„Mit Aussetzern" heißt: In acht Bildern am Stück liefert das Modell nur ein Fünftel der Deckkraft.
In diesen Szenen ist „Fein" nicht besser als „Klein"; an zwei von drei Fotos mit unruhigem
Hintergrund war es genauer. Was auf einem bestimmten Rechner besser aussieht, zeigt der Vergleich
über „Filter".

- Beim ersten Mal lädt der Browser die Erkennung vom eigenen Server (klein rund 10,7 MB, fein
  rund 26 MB, stark rund 48,9 MB). Das dauert je nach Verbindung einige Sekunden. Danach muss
  der Browser sie nicht nochmals herunterladen: Er behält sie und fragt nur nach, ob sie sich
  geändert hat.
- **Zwei Grafikkarten im Rechner** (etwa eine kleine im Prozessor und eine starke): Chrome
  nimmt von sich aus die kleine, auch wenn die Seite die starke anfragt (gemessen am
  14.12.2026 an einer RTX 4070 neben einer AMD-Einheit: WebGPU und WebGL2 bleiben bei der
  kleinen). Damit „Standard" oder die starke Stufe läuft, muss Windows Chrome zur starken Karte schicken:
  Einstellungen → System → Bildschirm → Grafik → Chrome hinzufügen → „Hohe Leistung". Danach
  Chrome neu starten.
- Die Erkennung braucht Rechenleistung im eigenen Gerät. Auf älteren Handys kann das
  Bild träge werden, dann lieber „Ohne" wählen.
- Am besten funktioniert die Erkennung bei Licht von vorne. Gegenlicht und dunkle Räume
  machen die Ränder unsauber. Feines, helles Haar vor hellem Grund bleibt die schwerste
  Stelle, in jeder Stufe.
- Fehlt die Schaltfläche, kann dieser Browser keine Hintergrund-Erkennung ausführen.

**Fehlersuche:** Was die Erkennung gerade macht, steht im Browser unter
`window.__meetHintergrund` (in der Konsole der Entwicklerwerkzeuge eingeben): `stufe`,
`modellMs` und `bildMs` (Zeit je Bild), `kurztest` (Ergebnis der Messung der Grafikkarte).
`ausgesetzt` zählt die Bilder, in denen ein Aussetzer überbrückt wurde. Die Stufe lässt sich
unter [Feineinstellung](#feineinstellung) festlegen.

### Was bei Störungen passiert

| Situation | Verhalten |
|---|---|
| Kamera oder Mikrofon gesperrt | Hinweisband oben in der Mitte („Folgende Geräte konnten nicht aktiviert werden: …") mit „Erneut versuchen". Nach der Freigabe im Browser drücken, dann verschwindet der Hinweis |
| Ton vom Browser blockiert | Hinweisband mit „Ton einschalten" |
| Kurze Trennung (WLAN-Wechsel, Neustart des Meeting-Servers) | Hinweisband „Verbindung unterbrochen…", die [Verbindungsanzeige](#verbindungsanzeige) wird rot. Die Seite findet die Verbindung von selbst wieder, ohne Klicken |
| Die Trennung dauert länger (etwa eine Minute) | „Verbindung getrennt" mit „Erneut beitreten" und „Zur Startseite". Ist der Server wieder da, holt „Erneut beitreten" die Person zurück |
| Zeitraum abgelaufen, du bist noch drin | nichts: Das Meeting läuft weiter, in der Kopfzeile steht „läuft weiter" |
| In der Verwaltung beendet | „Dieses Meeting ist beendet" mit „Zur Startseite" |
| Seite neu geladen | gleichbedeutend mit Verlassen; mit „Teilnehmen" wieder einsteigen |
| „Abbrechen" während „Verbindung wird hergestellt…" | die Seite ist sofort zurück auf der Einstiegsseite. Der begonnene Beitritt läuft im Hintergrund noch kurz zu Ende und wird dann sauber getrennt (höchstens 20 Sekunden); die anderen sehen die Person höchstens kurz aufleuchten. Würde er einfach abgerissen, könnte sie als stummer Teilnehmer ohne Bild und Ton im Raum bleiben und einen Platz belegen |
| „Dein Hintergrund lässt sich nicht einrichten. Deine Kamera bleibt aus" | Beim Beitritt oder beim Einschalten der Kamera konnte der Hintergrund nicht laden, etwa weil die Verbindung abbrach. Noch einmal auf „Kamera" drücken versucht es erneut, „Kamera ohne Hintergrund" schaltet sie ohne ein |
| Hintergrund lässt sich im laufenden Meeting nicht einrichten | „Der Hintergrund konnte nicht geladen werden", die Wahl steht dann wieder auf „Ohne". Meist fehlt Rechenleistung oder der Browser kann kein WebAssembly |
| „Dein Hintergrund ist aus, die anderen sehen deinen echten Raum" | Die Grafikkarte reicht für den Filter „Standard" nicht, oder der Browser findet keine. Über „Filter wählen" einen anderen nehmen, etwa „LiteMatte". Auf einem Rechner mit zwei Grafikkarten Chrome in Windows auf „Hohe Leistung" stellen und neu starten (siehe [Hintergrund](#hintergrund)) |
| Die Erkennung versagt mitten im Meeting (etwa die Grafikkarte fällt aus) | Sie lässt das Kamerabild **nicht** unverändert durch: Die anderen sehen das letzte Bild weiter statt deinem Raum. Sie versucht es nach drei Bildern eine Stufe tiefer, und nach einer halben Sekunde sagt dir ein Hinweisband: „Der Hintergrund funktioniert gerade nicht". Dann unter „Hintergrund" etwas anderes oder „Ohne" wählen. Rechnet sie wieder von selbst, verschwindet der Hinweis |
| Hintergrund flackert, die Ränder sind unsauber, die Haare fehlen | Unter „Hintergrund" → „Feineinstellung" steht, welche Stufe rechnet; dort helfen die Regler (siehe [Feineinstellung](#feineinstellung)). Auf einem Rechner mit zwei Grafikkarten hilft die Windows-Einstellung „Hohe Leistung" für Chrome. Dazu hilft Licht von vorne; feines helles Haar vor hellem Grund bleibt schwer |
| Vollbild des geteilten Bilds verweigert der Browser | kurzer Hinweis „Vollbild ist hier nicht möglich", verschwindet nach fünf Sekunden von selbst |
| Die Verwaltung verlängert das Meeting, während du drin sitzt | die Restzeit in der Kopfzeile springt auf das neue Ende. Du musst nichts tun |

Nach einem Neustart des Meeting-Servers waren im Test nach rund 8 Sekunden alle wieder
mit Bild und Ton drin. Was jemand währenddessen sagt, geht für die anderen verloren: im
Zweifel den letzten Satz wiederholen, sobald alle wieder da sind.

### Text für die Einladung

```
Hallo zusammen,

unser Video-Meeting ist am Sonntag, 13.12.2026, von 13:00 bis 14:00 Uhr.

Link: https://meet.tnickel-ki.de/269382
Alternativ https://meet.tnickel-ki.de öffnen und die Zahl 269382 eingeben.

Bitte beim Einsteigen deinen Namen angeben und Kamera und Mikrofon erlauben,
wenn der Browser danach fragt. Der Link gilt nur im genannten Zeitraum.
```

## Regeln und Grenzen

| Regel | Wert | Eingestellt in |
|---|---|---|
| Personen je Meeting | höchstens 20. Die 21. Person bekommt „Dieses Meeting ist voll" | `MAX_PARTICIPANTS` in `.env` (2 bis 20) |
| Geplante Dauer eines Meetings | 5 Minuten bis 24 Stunden, oder permanent | `server/config.js` (`limits`) |
| Vor dem Anfang | kein Beitritt, die Meldung nennt den Anfang. Wer es versucht, steht mit Namen im Protokoll und in der Verwaltung bei diesem Meeting (siehe „Name") | – |
| Nach dem geplanten Ende | läuft weiter, solange jemand drin ist, und schließt 60 Sekunden nach dem Letzten. Ist zum Ende niemand drin, schließt es sofort | `server/scheduler.js`, `overtimeEmptySeconds` in `server/config.js` |
| Meeting-Zahl | 6 Stellen, bei permanenten Meetings 8 | `server/meetings.js` |
| Nach „Beenden" in der Verwaltung | bleibt beendet, auch gegen „Zeitraum ändern" | – |
| Zeitraum ändern | laufend: nur das Ende; permanent: gar nicht; geplant und abgelaufen: frei verlegen, mit denselben Grenzen wie beim Anlegen | `server/meetings.js` (`validateWindowChange`) |
| Geplante, laufende und permanente Meetings zusammen | höchstens 50 | `server/config.js` (`limits`) |
| Name | 1 bis 40 Zeichen, für alle Teilnehmer sichtbar, wird nicht gespeichert. Eine Ausnahme: Wer vor dem Anfang eines Meetings anklopft, wird bei diesem Meeting festgehalten – höchstens zehn Namen mit erster und letzter Uhrzeit und Zahl der Versuche, dazu die Gesamtzahl der Versuche. Sichtbar nur in der Verwaltung und im Protokoll, weg mit dem Meeting | `EARLY_VISITOR_LIMIT` in `server/meetings.js` (`recordEarlyVisit`) |
| Titel | bis 80 Zeichen, nur in der Verwaltung sichtbar | – |
| Chat | bis 500 Zeichen je Nachricht, die neuesten 500 Nachrichten bleiben auf dem Server, bis das Meeting endet. Je Minute und Adresse 60-mal lesen und 30-mal schreiben oder entfernen; falsche Zahlen zählen wie beim Beitritt, wer schon beitrat, wird davon nicht gebremst | `chatTextMaxLength`, `chatMaxMessages` in `server/config.js`, `findChatMeeting` in `server/app.js` |
| Eigenes Hintergrundbild | höchstens 25 MB, wird auf 1280 Pixel verkleinert, bleibt im eigenen Browser | `OWN_IMAGE_MAX_BYTES` in `src/client/app.js` |
| Filter „Standard" (Vorgabe) | Kurztest der Grafikkarte ab 300 GFLOP/s (kleine AMD-Einheit: 175, RTX 4070: 22 500), danach Robust Video Matting mit höchstens 25 ms je Bild; sonst kein Hintergrund | `STANDARD_GRENZE` in `src/client/hintergrund/stufe.js` |
| Stufen der eigenen Hintergrund-Erkennung | Bei „Automatisch": Kurztest der Grafikkarte ab 10 000 GFLOP/s: MODNet in voller Größe; ab 4 000: verkleinert; darunter oder ohne WebGPU: MediaPipe fein, ohne echte Grafikkarte klein. Zur Laufzeit zurück, wenn das Erkennen im Mittel länger als 60 ms braucht (fein: 45 ms; zehn Bilder am Stück) oder ein Bild länger als 500 ms. Eine fest gewählte Stufe (`meet:hintergrund-stufe`) schaltet nie zurück | `src/client/hintergrund/stufe.js` |
| Beitrittsversuche | 20 je Minute und Adresse; nginx lässt zudem höchstens 5 Anfragen je Sekunde und Adresse zum Beitritt durch | `server/app.js`, `deploy/nginx-meet.conf`, `deploy/nginx-meet-limits.conf` |
| Zustandsprüfung der Einstiegsseite (der Punkt am Feld mit der Zahl) | 30 Anfragen je Minute und Adresse, darin höchstens sechs verschiedene Meeting-Zahlen. Dieselbe Zahl bleibt immer abfragbar | `server/app.js` (`statusLimiter`, `statusVariety`), `server/limiter.js` |
| Falsche Meeting-Zahlen je Adresse (bei IPv6: je Adressblock) | nach 3 verschiedenen falschen Zahlen 5 Minuten gesperrt, nach 3 weiteren 60 Minuten, danach jedes Mal 24 Stunden. Nach 24 Stunden ohne Fehler beginnt es wieder von vorn. Dieselbe falsche Zahl zählt nur einmal, Beitritt und Zustandsprüfung zählen zusammen. Wer von seiner Adresse aus schon nach der richtigen Zahl gefragt hat, kommt trotzdem hinein | in der Verwaltung, Karte „Schutz vor Durchprobieren"; Vorgaben: `CODE_LOCK_DEFAULTS` in `server/app.js`, `server/lockout.js` |
| Falsche Meeting-Zahlen, alle Adressen zusammen | 100 je Minute, aus Beitritten und Zustandsprüfung. Danach prüft der Server kurz keine Zahl mehr („Zu viele Versuche. Bitte kurz warten."). Wer von seiner Adresse aus schon nach der richtigen Zahl gefragt hat, kommt trotzdem hinein | `wrongCodesPerMinute` in `server/config.js`, `findMeeting` in `server/app.js` |
| Anmeldeversuche | je Adresse (bei IPv6: je Adressblock) 3 Versuche frei; schlagen 3 fehl, Wartezeit von 30 Sekunden, jeder weitere Fehler verdoppelt sie, höchstens 15 Minuten. Auch gleichzeitige Anfragen ändern daran nichts. Für alle Adressen zusammen: 10 Versuche aus 3 Adressen in einer Viertelstunde pausieren die Anmeldung für alle, ebenfalls 15 Minuten. nginx lässt zudem höchstens 6 je Minute und Adresse durch | `server/lockout.js` (`LOGIN_LOCK` steht in `server/app.js`), `deploy/nginx-meet.conf`, `deploy/nginx-meet-limits.conf` |
| Wo das Backend erreichbar ist | nur auf dem eigenen Server (localhost), von außen nur über nginx | `HOST` in `.env` |
| Dauer der Anmeldung | 8 Stunden | `server/config.js` (`limits`) |
| Aufbewahrung in der Liste | beendete Meetings verschwinden nach 30 Tagen | `server/config.js` (`limits`) |

Aus der Antwort beim Beitritt ist ablesbar, ob es eine Zahl überhaupt gibt („beginnt am …"
statt „Kein Meeting mit dieser Zahl gefunden."). Dasselbe sagt die Zustandsprüfung der
Einstiegsseite (`/api/meetings/<Zahl>`, ohne Anmeldung): Sie nennt Zustand, Anfang und
Ende des Meetings, nie den Titel und nie, wer wartete. Geschützt ist beides nur über die
Zahl der Versuche: Von einer Adresse gehen mit den Vorgaben am ersten Tag höchstens neun
falsche Zahlen durch, danach drei am Tag, und 100 falsche Zahlen je Minute über alle
Adressen zusammen. Die 8-stellige Zahl eines permanenten Meetings zu erraten
dauert damit selbst mit beliebig vielen Adressen im Schnitt über 300 Tage. Im Protokoll
steht jede Sperre: „Meeting-Zahlen: Adresse für 5 Minuten gesperrt".

Hat sich jemand selbst ausgesperrt, hilft Warten oder in der Verwaltung: Sperre ausschalten,
speichern, wieder einschalten, speichern. Das hebt alle Sperren auf. Die Zählung lebt nur im
Speicher, ein Neustart des Backends (etwa ein Update) setzt sie ebenfalls zurück. Geänderte
Zeiten gelten ab der nächsten Sperre. Alle hinter demselben Internetanschluss teilen sich
eine Adresse und damit auch die Sperre.

## Auf dem Server einrichten

Alles liegt in `/opt/meet` und läuft über Docker Compose in zwei Containern: `livekit`
(Ton und Bild) und `app` (das Meet-Backend). nginx bleibt, wie es ist, und bekommt nur
zwei eigene Dateien dazu: die Seite und die Begrenzungen. Die Reihenfolge ist wichtig:
Erst DNS, dann eine Übergangs-Seite in nginx und das Zertifikat, dann die Dateien, dann
die richtige Seite, zum Schluss starten. Insgesamt rund 20 Minuten, zzgl. Wartezeit auf
DNS.

Auf dem Server arbeitest du als root (`sudo -i`). Adresse, Benutzername und Schlüssel
für den Serverzugang stehen in `deploy.ps1` des Homepage-Projekts; unten heißen sie
`<benutzer>@<server>` und `<schlüssel>`.

### 1. DNS

Bei deinem Domain-Anbieter zwei A-Records auf die Adresse des Servers legen:

| Name | Typ | Wert |
|---|---|---|
| `meet.tnickel-ki.de` | A | Adresse des Servers |
| `turn.meet.tnickel-ki.de` | A | Adresse des Servers |

Prüfen, von deinem Rechner aus (es kann einige Minuten dauern):

```
nslookup meet.tnickel-ki.de
nslookup turn.meet.tnickel-ki.de
```

Beide Antworten müssen die Adresse des Servers zeigen.

### 2. Firewall

Anders als deine anderen Dienste braucht Meet vier Port-Nummern, die von außen direkt
erreichbar sind: 7881, 7882, 3478 und 5349. Die Container laufen dafür im Netz des
Servers, die ufw-Regeln gelten also ganz normal (Docker umgeht sie hier nicht).

```
ufw allow 7881/tcp   # Ton und Bild über TCP
ufw allow 7882/udp   # Ton und Bild über UDP
ufw allow 3478/udp   # Relay für strenge Netze
ufw allow 5349/tcp   # Relay über TLS (wirkt bislang nicht, siehe Schritt 5)
ufw status
```

3478 braucht nur die UDP-Regel: Der Relay-Dienst lauscht dort nicht über TCP, eine
Verbindung wird abgewiesen (gemessen am 13.12.2026). Relay über TCP meint LiveKit
verschlüsselt, dazu Schritt 5.

Die Firewall muss außerdem alles andere draußen halten, vor allem zwei Ports, die nur der
eigene Server braucht: **7880** (die Verwaltungsschnittstelle von LiveKit) und **3005**
(das Meet-Backend). Wäre 3005 von außen erreichbar, käme jemand an den Begrenzungen von
nginx vorbei. 7880 gehört LiveKit und verlangt dessen Schlüssel, muss aber genauso
draußen bleiben. Beide lauschen auf dem Server (`ss -ltnp` zeigt sie), dürfen von außen
aber nicht erreichbar sein. Prüfen:

```
ufw status verbose     # bei „Default" muss „deny (incoming)" stehen
```

Und von einem anderen Rechner aus, etwa deinem eigenen in PowerShell:

```
Test-NetConnection meet.tnickel-ki.de -Port 7881    # muss gelingen:  TcpTestSucceeded : True
Test-NetConnection meet.tnickel-ki.de -Port 7880    # muss scheitern: TcpTestSucceeded : False
Test-NetConnection meet.tnickel-ki.de -Port 3005    # muss scheitern: TcpTestSucceeded : False
```

Das Meet-Backend hilft von selbst mit: Es lauscht, auch ohne Angabe von `HOST`, nur auf
localhost.

### 3. Zertifikat

Ein Zertifikat für beide Adressen gemeinsam, so wie beim AktienAnalysator. Let's Encrypt
prüft, ob es unter jeder der beiden Adressen über Port 80 eine Datei vom Server abrufen
kann. Die richtige Seite braucht das Zertifikat aber schon und leitet Port 80 auf HTTPS
weiter. Deshalb zuerst eine Übergangs-Seite, die nur Port 80 bedient; Schritt 6 ersetzt
sie durch die richtige. Deren Block für Port 80 ist derselbe geblieben, die Regel für die
Prüfdateien gilt also auch später bei jeder Verlängerung.

Übergangs-Seite anlegen, `nano /etc/nginx/sites-available/meet-tnickel-ki.conf`:

```
server {
    listen 80;
    listen [::]:80;
    server_name meet.tnickel-ki.de turn.meet.tnickel-ki.de;

    # Prüfdateien von Let's Encrypt, beim Holen und bei jeder Verlängerung
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
    }

    location / {
        return 301 https://meet.tnickel-ki.de$request_uri;
    }
}
```

Verzeichnis für die Prüfdateien anlegen, die Seite freischalten, nginx neu laden:

```
mkdir -p /var/www/letsencrypt
ln -s /etc/nginx/sites-available/meet-tnickel-ki.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

Meldet `nginx -t` einen Fehler, Verlinkung und Datei wieder entfernen:
`rm /etc/nginx/sites-enabled/meet-tnickel-ki.conf /etc/nginx/sites-available/meet-tnickel-ki.conf`.

Jetzt das Zertifikat. `-w` ist das Verzeichnis, in das certbot die Prüfdateien legt:

```
certbot certonly --webroot -w /var/www/letsencrypt -d meet.tnickel-ki.de -d turn.meet.tnickel-ki.de
```

Prüfen: `ls /etc/letsencrypt/live/meet.tnickel-ki.de/` zeigt unter anderem
`fullchain.pem` und `privkey.pem`. Bricht certbot mit „DNS problem" ab, kennt die
Adresse noch nicht jeder: einige Minuten warten und wiederholen.

**Warum `--webroot` und nicht `--nginx` wie bei den anderen Seiten?** Mit `--nginx`
schreibt certbot für die Prüfung vorübergehend alle nginx-Konfigurationsdateien des
Servers um und lädt nginx neu. Auf einem Server mit vielen Seiten ist das ein Eingriff in
fremde Dateien. Beim Einrichten von Meet schlug die Prüfung auf diese Weise genau einmal
fehl: Die erste Anfrage von Let's Encrypt kam in der Sekunde, in der nginx noch auf die
umgeschriebene Konfiguration umschaltete. Mit `--webroot` legt certbot nur eine Datei in
das Verzeichnis ab und löscht sie nach der Prüfung; nginx bleibt unverändert.

Der Name `turn.meet.tnickel-ki.de` gehört in den Block für Port 80 (in der
Übergangs-Seite und in `deploy/nginx-meet.conf`): Let's Encrypt ruft die Prüfdatei für
jeden Namen unter diesem Namen ab. Ob die Verlängerung klappt, prüft
`certbot renew --dry-run` in Schritt 8.

### 4. Meet ablegen

Zuerst lokal, im Projektordner. Schnüren tut git selbst: Das Paket enthält genau den Stand
des letzten Commits – nichts Uncommittetes, kein `node_modules`, keine `.env`, keine
Testdaten und nicht die Anleitung mit ihren Bildern –, und git schreibt die Nummer des
Commits nach `build.json`. Daher steht später in der Verwaltung, in der Startzeile des
Protokolls und im Lebenszeichen des Servers (`/api/health`), welche Fassung läuft (siehe
[Versionsnummer](#versionsnummer)). Voraussetzung ist ein committeter Stand. Das Paket
landet eine Ebene höher, ein Archiv im Projektordner selbst würde sonst mit eingepackt:

```
cd D:\AntiGravitySoftware\GitWorkspace\Meet
git -c core.autocrlf=false archive --format=tar.gz -o ../meet.tar.gz HEAD
scp -i <schlüssel> ../meet.tar.gz <benutzer>@<server>:/tmp/
del ../meet.tar.gz
```

`-c core.autocrlf=false` gehört dazu: Auf Windows stellte git sonst beim Schnüren die
Zeilenenden um (gemessen am 13.12.2026: 599 Windows-Zeilenenden allein in `server/app.js`),
und der Server bekäme die Dateien in einer anderen Form als im Repository.

Dann auf dem Server:

```
mkdir -p /opt/meet
tar -xzf /tmp/meet.tar.gz -C /opt/meet --no-same-owner && rm /tmp/meet.tar.gz
cd /opt/meet
cp deploy/.env.server.example .env && chmod 600 .env
nano .env
```

`--no-same-owner` sorgt dafür, dass die Dateien root gehören, egal was im Archiv steht.
git schreibt zwar ohnehin `root` hinein; ohne den Schalter würde tar aber jedem Archiv
glauben, das einen anderen Eigentümer nennt.

Die Werte für `.env`:

| Zeile | Wert |
|---|---|
| `BASE_URL`, `HOST`, `TRUST_PROXY`, `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `ADMIN_USER` | stehen schon in der Vorlage, nicht ändern |
| `LIVEKIT_API_KEY` | `openssl rand -hex 16` |
| `LIVEKIT_API_SECRET` | `openssl rand -hex 32` |
| `LIVEKIT_KEYS` | dasselbe Paar noch einmal, im Format `<API-Key>: <API-Secret>` (Doppelpunkt und Leerzeichen) |
| `SESSION_SECRET` | `openssl rand -hex 48` |
| `ADMIN_PASSWORD_HASH` | kommt von `npm run hash-password` (lokal im Projektordner), mitsamt den einfachen Anführungszeichen, die das Skript mit ausgibt |

`npm run hash-password` fragt nach dem Passwort und einer Wiederholung (mindestens 12
Zeichen) und gibt die fertige Zeile aus.

**Die einfachen Anführungszeichen um den Hash gehören dazu.** Der Hash enthält `$`
(`scrypt$…$…`), und Docker Compose wertet in `.env` alles nach einem `$` als Namen einer
Variablen und ersetzt es durch leer. Ohne die Anführungszeichen käme bei der Anwendung
ein Rest an, mit dem keine Anmeldung gelingt. Seit dem 13.12.2026 verweigert die Anwendung
darum den Start, wenn der Hash nicht die Form `scrypt$N$r$p$salz$hash` hat. Beim Einrichten
am Server ist genau das passiert.

Noch auf dem Server prüfen: Zeigt `ip addr` die öffentliche Adresse des Servers direkt
an einer Netzwerkkarte, passt `livekit/prod.yaml` so. Zeigt sie nur private Adressen
(10.x, 172.16.x bis 172.31.x, 192.168.x), dort bei `use_external_ip` `true` eintragen.

### 5. Zertifikat-Hook

Der Relay-Dienst braucht das Zertifikat als Kopie in `/etc/livekit/certs`. Bei jeder
Verlängerung durch certbot muss die Kopie mitgezogen und LiveKit neu gestartet werden.
Dafür sorgt das Skript `deploy/livekit-certs.sh`, das certbot nach jeder Verlängerung
aufruft. Die erste Kopie legst du einmal von Hand an:

```
install -d -m 0750 /etc/livekit/certs
install -m 0755 /opt/meet/deploy/livekit-certs.sh /etc/letsencrypt/renewal-hooks/deploy/livekit-certs.sh
install -m 0640 /etc/letsencrypt/live/meet.tnickel-ki.de/fullchain.pem /etc/livekit/certs/fullchain.pem
install -m 0640 /etc/letsencrypt/live/meet.tnickel-ki.de/privkey.pem /etc/livekit/certs/privkey.pem
```

Prüfen: `ls -l /etc/livekit/certs` zeigt beide Dateien. Den Hook selbst testest du in
Schritt 8.

**Grenze, gemessen am 13.12.2026: Der Relay-Dienst über TLS wirkt auf diesem Server
nicht.** LiveKit (Version 1.14.0) nennt seinen Browsern für den verschlüsselten Relay
fest `turns:<Name>:443`, egal welcher Port bei `tls_port` steht (so steht es im Quelltext,
`pkg/service/roommanager.go`). Port 443 gehört aber nginx, für alle Seiten. Der Browser
findet dort nginx statt des Relay-Dienstes; der eingerichtete Port 5349 wird nirgends
genannt. Was wirkt, von außen gemessen: der direkte Weg über 7882 (UDP) und 7881 (TCP)
und der Relay über 3478 (UDP). Zwei Auswege stehen offen:

- Den verschlüsselten Relay ausbauen. Dann entfallen Port 5349, der Name
  `turn.meet.tnickel-ki.de`, die Zertifikats-Kopie und dieser Hook.
- nginx auf 443 vorschalten, sodass es Verbindungen für `turn.…` an den Relay-Dienst
  weiterreicht. Das ändert Port 443 für alle Seiten des Servers und ist eine Entscheidung
  für sich.

### 6. nginx einbinden

Zwei Dateien, beide gehören Meet allein; `deploy.ps1` des Homepage-Projekts überschreibt
sie nicht. Die Begrenzungen müssen im `http`-Block von nginx stehen, bei Debian und
Ubuntu ist dafür der Ordner `/etc/nginx/conf.d/` vorgesehen. Die Seite kommt wie die
anderen nach `sites-available`. Sie ersetzt die Übergangs-Seite aus Schritt 3; deren
Verlinkung bleibt bestehen, und der Block für Port 80 ist derselbe geblieben.

Vorher die Übergangs-Seite aufheben, dann die Protokolldatei anlegen, die beiden Dateien
kopieren und nginx neu laden:

```
cp /etc/nginx/sites-available/meet-tnickel-ki.conf /tmp/meet-uebergang.conf
install -o www-data -g adm -m 0640 /dev/null /var/log/nginx/meet_access.log
cp /opt/meet/deploy/nginx-meet-limits.conf /etc/nginx/conf.d/meet-limits.conf
cp /opt/meet/deploy/nginx-meet.conf /etc/nginx/sites-available/meet-tnickel-ki.conf
nginx -t && systemctl reload nginx
```

Die Datei bringt zwei Dinge mit, die für Meet anders sind als die Vorgabe des Servers:

- **Ein eigenes Zugriffsprotokoll**, `/var/log/nginx/meet_access.log`: Adresse, Zeitpunkt,
  Art und Pfad der Anfrage, Status, Größe, Herkunftsseite und Browser – aber ohne Cookies
  und ohne den Teil hinter dem Fragezeichen der Adresse. Die Vorgabe in `/etc/nginx/nginx.conf`
  schreibt die Cookies mit, auch das Anmelde-Cookie der Verwaltung, und in der Adresse der
  Signalisierung steckt das Zugangstoken. Die Datei legt nginx nicht selbst an, sie steht
  deshalb in den Befehlen: Würde nginx sie anlegen, könnte jeder Benutzer des Servers sie
  lesen. Wie die anderen wird sie nach 14 Tagen überschrieben.
- **Gepackte Auslieferung** von Seiten, Stylesheet, Schnittstelle und Programmdatei. Die
  Vorgabe des Servers packt nur HTML. Die Programmdatei der Einstiegsseite hat 654 KB,
  gepackt rund 180 KB (am Server am 13.12.2026 gemessen: 180463 Bytes).

Meldet `nginx -t` einen Fehler, nginx hängt sonst auch beim nächsten Neuladen durch ein
anderes Projekt daran. Die Übergangs-Seite zurückholen und die Begrenzungen entfernen,
dann ist der Zustand von vor diesem Schritt wiederhergestellt:

```
cp /tmp/meet-uebergang.conf /etc/nginx/sites-available/meet-tnickel-ki.conf
rm /etc/nginx/conf.d/meet-limits.conf
nginx -t
```

### 7. Starten

```
cd /opt/meet
docker compose up -d --build
docker compose ps
```

Der erste Aufbau dauert einige Minuten. Danach zeigen beide Dienste „Up". Hinter `app`
steht nach rund einer halben Minute zusätzlich „(healthy)": der Container hat gemeldet,
dass Meet antwortet.

### 8. Alles prüfen

| Prüfung | Erwartet |
|---|---|
| `docker compose ps` | `livekit` und `app` stehen auf „Up", `app` auf „(healthy)" |
| `docker compose logs --tail=50 livekit`, danach `docker compose logs --tail=50 app` | keine Zeile von Meet mit `FEHLER` in den ersten Spalten; die letzte `INFO`-Zeile beginnt mit „Meet", danach folgen Versionsnummer und Stand, z. B. „Meet 0.3.0 (Stand 1a2b3c4) läuft auf …" |
| `curl -s https://meet.tnickel-ki.de/api/health` | `{"ok":true,"version":"0.3.0","build":"1a2b3c4"}`. `build` ist die abgekürzte Nummer des Commits, aus dem das Paket geschnürt wurde; sie stimmt mit der Zeile überein, die lokal `git log --oneline -1` zeigt (siehe [Versionsnummer](#versionsnummer)) |
| `curl -s -o /dev/null -w '%{size_download} Bytes, %{http_code}\n' -H 'Accept-Encoding: gzip' https://meet.tnickel-ki.de/js/app.bundle.js` | am 13.12.2026 `180463 Bytes, 200`: Die Programmdatei kommt gepackt an (ungepackt sind es 653997 Bytes; beides ändert sich mit jeder Änderung am Quelltext, entscheidend ist der Unterschied) |
| In der Verwaltung angemeldet haben, danach `grep -c meet_session /var/log/nginx/meet_access.log` und `grep -c 'access_token=' /var/log/nginx/meet_access.log` | beides `0`: Das Zugriffsprotokoll von Meet enthält weder das Anmelde-Cookie noch Zugangstoken |
| `https://meet.tnickel-ki.de/admin` im Browser | die Anmeldung erscheint, darunter steht „Meet 0.3.0 · Stand 1a2b3c4" mit derselben Nummer wie `build`; anmelden klappt, und rechts oben neben „Abmelden" steht dieselbe Angabe |
| Meeting anlegen, in einem zweiten Fenster beitreten | das eigene Bild ist zu sehen, im ersten Fenster das des anderen |
| Mit dem Handy über Mobilfunk beitreten (nicht im heimischen WLAN) | Bild und Ton kommen an. Das zeigt, dass 7881 und 7882 wirklich von außen offen sind |
| Von einem anderen Rechner aus, wie in [Schritt 2](#2-firewall): `Test-NetConnection meet.tnickel-ki.de -Port 7880`, danach `-Port 3005` | beides `TcpTestSucceeded : False`. Bei `-Port 7881` steht `True` |
| In der Verwaltung dreimal falsch anmelden | ab dem dritten Fehler zeigt die Schaltfläche „Noch 30 s warten", und im Protokoll von `app` steht „Anmeldung für diese Adresse pausiert". Danach mit dem richtigen Passwort anmelden |
| In der Verwaltung ein laufendes Meeting verlängern („Zeitraum") | bei einer Person, die drin sitzt, springt die Restzeit in der Kopfzeile auf das neue Ende |
| Sechs Anmeldungen innerhalb weniger Sekunden, etwa per Skript | nginx weist die überzähligen mit 429 ab, bevor die Anwendung sie zählt. Wer hektisch rät, scheitert an beiden Begrenzungen |
| `certbot renew --dry-run` | für `meet.tnickel-ki.de` steht „success" am Ende. Das prüft die spätere Verlängerung an allen Namen, ohne etwas zu ändern (certbot rechnet dort mit einer Test-Umgebung). In einem Terminal gestartet beginnt er sofort; ohne Terminal (Skript, ferngesteuert) hängt `--no-random-sleep-on-renew` daran, sonst wartet certbot erst eine zufällige Zeit ab |
| `ufw status` | die vier neuen Regeln stehen dabei |

Am 13.12.2026 ist diese Liste abgearbeitet, soweit es ohne echte Geräte geht, von einem
anderen Rechner aus: Container, Protokolle, Zustandsprüfung, Ports (443, 7881 und 5349
erreichbar; 7880 und 3005 unter allen Namen und über die nackte Adresse draußen), Hook,
Probe-Verlängerung, Firewall. Die drei Zeilen zur Versionsangabe kamen beim ersten Einsatz
dieser Fassung dazu und sind ebenfalls von außen geprüft (13.12.2026, 23:57 Uhr): Die
Verwaltung, die Startzeile und das Lebenszeichen nannten denselben Stand wie das Paket,
und die ausgelieferten Dateien waren bytegleich mit dem lokal getesteten Stand. Die
Anmeldung ist über die echte Adresse geprüft, samt
Wartezeit nach drei Fehlversuchen und der gröberen Begrenzung durch nginx. Und Ton und
Bild: Zwei unsichtbare Browser mit Kunstbild traten über das Internet bei und sahen
sich gegenseitig. Gemessen wurde der Weg, den der Browser dafür wählte, einmal erzwungen
je Richtung: IPv4 über UDP (7882), IPv4 über TCP (7881), IPv6 über UDP und der Relay über
UDP (3478). Alle vier trugen Bild und Ton. Nicht am Server geprüft sind die drei Zeilen,
die echte Geräte oder Hände brauchen: anmelden im Browser, Beitritt mit dem Handy über
Mobilfunk, Verlängern während eines laufenden Meetings.

Den Hook testest du, indem du die Zertifikats-Kopie entfernst und ihn von Hand aufrufst.
Er legt die Kopie neu an und startet LiveKit einmal neu, also vor dem ersten echten
Meeting:

```
cd /opt/meet
rm /etc/livekit/certs/*.pem
RENEWED_LINEAGE=/etc/letsencrypt/live/meet.tnickel-ki.de /etc/letsencrypt/renewal-hooks/deploy/livekit-certs.sh && echo "Hook OK"
ls -l /etc/livekit/certs
```

Erwartet: „Hook OK", danach liegen beide Dateien wieder da und `docker compose ps`
zeigt `livekit` weiterhin auf „Up". Fehlt „Hook OK", die Fehlermeldung lesen; die Kopie
selbst legst du mit den beiden `install`-Zeilen aus Schritt 5 wieder an.

### 9. Dienste-Übersicht ergänzen

Im Homepage-Projekt `doc/SERVER_DIENSTE.md` um Meet ergänzen. Diese Zeilen passen in die
Tabelle:

```
| 3005 | Meet-Backend | Docker (`meet-app`) | `meet.tnickel-ki.de` | Projekt `Meet`: `docker-compose.yml`, Anleitung `doc/ANLEITUNG.md` |
| 7880 | LiveKit-Signalisierung | Docker (`livekit`) | `meet.tnickel-ki.de/rtc` über nginx | Projekt `Meet`: `livekit/prod.yaml` |
| 7881, 7882 | LiveKit: Ton und Bild | Docker (`livekit`) | **direkt (ufw)** | Projekt `Meet`: `doc/ANLEITUNG.md` |
| 3478/udp, 5349/tcp | LiveKit-Relay (TURN) | Docker (`livekit`) | **direkt (ufw)** | Projekt `Meet`: `doc/ANLEITUNG.md` |
```

Und als eigener Abschnitt:

```
## Meet (Docker)

- Verzeichnis `/opt/meet` (Einstellungen in `.env`, Daten im Docker-Volume `meet-data`)
- Zwei Container im Netz des Servers (`network_mode: host`): `livekit` und `app`. Dadurch gelten die ufw-Regeln ganz normal
- nginx: `/etc/nginx/sites-available/meet-tnickel-ki.conf` – eigene Datei, `deploy.ps1` dieses Projekts überschreibt sie nicht. Zugriffsprotokoll von Meet in eigenem Format ohne Cookies: `/var/log/nginx/meet_access.log`
- Zertifikat-Verlängerung: `/etc/letsencrypt/renewal-hooks/deploy/livekit-certs.sh` kopiert das Zertifikat zu LiveKit
- Update ausschließlich aus dem Meet-Projekt, siehe dort `doc/ANLEITUNG.md`
```

Der Satz „Von außen erreichbar sind nur 22, 80 und 443 (ufw)" stimmt danach nicht mehr.
Ergänzen um: „sowie für Meet 7881/tcp, 7882/udp, 3478/udp, 5349/tcp".

## Im Betrieb

Alle Befehle in `/opt/meet`.

| Aufgabe | Befehl |
|---|---|
| Status | `docker compose ps` |
| Welche Version läuft | `docker compose logs --no-log-prefix app | grep ' läuft auf '` oder von überall `curl -s https://meet.tnickel-ki.de/api/health`; siehe [Versionsnummer](#versionsnummer) |
| Starten | `docker compose up -d` |
| Stoppen (beendet laufende Meetings) | `docker compose down` |
| Neustarten | `docker compose restart` |
| Fehler suchen | `docker compose logs --tail=100 app` (Meet) oder `docker compose logs -f livekit`; siehe [Protokoll lesen](#protokoll-lesen) |
| `.env` geändert | `docker compose up -d` liest die Datei neu ein |
| `livekit/prod.yaml` geändert | `docker compose restart livekit` |

### Protokoll lesen

Jede Zeile von Meet beginnt mit Zeitstempel, Ebene und Meldung:

```
2026-12-13T13:00:02.105+01:00 INFO    Meet 0.2.0 (Stand 1a2b3c4) läuft auf https://meet.tnickel-ki.de (Port 3005)
2026-12-13T13:03:41.870+01:00 INFO    Meeting 269382 angelegt
2026-12-13T13:04:05.123+01:00 WARNUNG Beitritt abgelehnt: Das Meeting hat noch nicht begonnen (269382, geplant 13.12. um 13:30 Uhr, Anna Schmidt versuchte es um 13:04 Uhr, 203.0.113.9)
2026-12-13T13:04:40.310+01:00 WARNUNG Anmeldung für diese Adresse pausiert: Wartezeit 30 Sekunden nach 3 Fehlversuchen (203.0.113.9)
2026-12-13T13:04:59.001+01:00 INFO    Beitritt 269382 von 203.0.113.9
2026-12-13T13:05:12.480+01:00 WARNUNG Zustandsabfrage ausgebremst: zu viele verschiedene Zahlen in einer Minute (475110, 203.0.113.9)
2026-12-13T13:10:14.551+01:00 FEHLER  Beitritt 269382 fehlgeschlagen (LiveKit nicht erreichbar): Error: fetch failed
```

| Ebene | Bedeutung |
|---|---|
| `INFO` | normaler Ablauf: Start, Beitritt, Meeting angelegt oder beendet, Anmeldung in der Verwaltung |
| `WARNUNG` | etwas wurde abgelehnt oder eine Anfrage war ungültig. Kein Fehler des Programms, aber oft der Grund, warum jemand nicht hineinkam. Die Meldung sagt immer den Grund, die Meeting-Zahl und die Adresse |
| `FEHLER` | etwas ist schiefgegangen: der Meeting-Server ist nicht erreichbar, ein Raum ließ sich nicht beenden, ein unerwarteter Fehler. Der Aufrufverlauf steht eingerückt in den Folgezeilen |

- Die Zeit ist Mitteleuropäische Zeit, mit Hundertstel-Sekunden.
- Die erste Zeile nach jedem Start nennt die Version: „Meet 0.3.0 (Stand 1a2b3c4) läuft
  auf …". Sie sagt auf einen Blick, welche Fassung seit dem Neustart läuft (siehe
  [Versionsnummer](#versionsnummer)).
- **Namen stehen nur an einer Stelle im Protokoll:** wenn jemand vor dem Anfang eines
  Meetings anklopft. Die Zeile nennt den Namen, die geplante Anfangszeit und den Zeitpunkt
  des Versuchs. So siehst du beim späteren Beginn, wer schon gewartet hat. In allen anderen
  Zeilen stehen nur Meeting-Zahl, Adresse und Uhrzeit. Zum Zuordnen genügt das.
- `Zustandsabfrage ausgebremst` meldet eine Adresse, die in einer Minute den Zustand von
  mehr als sechs verschiedenen Zahlen wissen wollte (oder mehr als 30-mal insgesamt
  fragte). Eine lange Folge solcher Zeilen von einer Adresse heißt: Jemand rät Zahlen. Die
  Zeile sagt nicht, ob es das Meeting zu der gefragten Zahl gibt.
- Jeder abgelehnte Anmeldeversuch steht als `WARNUNG Anmeldung fehlgeschlagen` mit der
  Adresse. Beginnt danach eine Wartezeit, steht sie in der nächsten Zeile; rät jemand aus
  mehreren Adressen, folgt `Anmeldung pausiert für alle`. Name und Passwort stehen nie
  im Protokoll.
- Stürzt Meet ab, steht es als `FEHLER  Absturz: nicht abgefangener Fehler, Meet wird
  beendet` im Protokoll; danach startet Docker den Container von selbst neu.
- Nur Warnungen und Fehler sehen: `docker compose logs --no-log-prefix app | grep -E "WARNUNG|FEHLER"`.
- Die Protokolle bleiben von allein begrenzt: Docker behält je Dienst fünf Dateien zu
  je 10 MB und verwirft die ältesten. Vorfälle von vor Wochen gibt es dann nicht mehr.
- **Das Protokoll lässt sich nicht überspülen.** Meldungen über Anfragen, die der
  Absender verschuldet hat (sinnlose Anfragen, abgewiesene Anmeldeversuche), stehen je
  Adresse höchstens 30-mal je Minute darin. Danach kommt nur noch eine Zeile mit dem
  Zusatz „– weitere derartige Meldungen dieser Adresse in dieser Minute unterdrückt".
  Sonst könnte jemand mit einem Strom sinnloser Anfragen die Spuren eines echten
  Angriffs aus dem Protokoll drängen. Echte Fehler (`FEHLER`) sind nie betroffen.

**Das Zugriffsprotokoll von nginx für Meet** liegt in `/var/log/nginx/meet_access.log`
(seit dem 13.12.2026 in einem eigenen Format, siehe [Schritt 6](#6-nginx-einbinden)). Jede
Zeile nennt Adresse, Zeitpunkt, Art und Pfad der Anfrage, Antwort, Größe, Herkunftsseite
und Browser:

```
203.0.113.9 - - [13/Dec/2026:13:04:05 +0100] "POST /api/join HTTP/1.1" 409 46 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) …"
203.0.113.9 - - [13/Dec/2026:13:05:12 +0100] "GET /rtc HTTP/1.1" 101 20102 "https://meet.tnickel-ki.de/269382" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) …"
```

Darin stehen keine Cookies und nichts hinter dem Fragezeichen der Adresse (dort steckt
bei der Signalisierung das Zugangstoken). Fehlerantworten des Servers findet man so:
`awk -F'"' '{ split($3, s, " "); if (s[1] >= 500) print }' /var/log/nginx/meet_access.log | tail`.
Ein `206` bei der Programmdatei (`/js/app.bundle.js`) heißt, dass der Browser einen
abgebrochenen Download fortsetzt: Die Leitung ist langsam oder wurde unterbrochen.

Das Protokoll von LiveKit (`docker compose logs livekit`) hat ein anderes Format und
ist nur nötig, wenn Ton und Bild nicht ankommen. Drei Arten von Zeilen dort sind für
sich genommen kein Grund zum Handeln:

- `UDP receive buffer is too small for a production set-up` stand bis zum 01.01.2027 bei
  jedem Start von LiveKit. Seitdem ist der Puffer so groß, wie LiveKit es für große
  Besprechungen empfiehlt: In `/etc/sysctl.d/99-meet-livekit.conf` steht
  `net.core.rmem_max = 5000000` (vorher 212992). Kommt die Zeile wieder, etwa auf einem
  neuen Server, die Datei anlegen, `sysctl -p /etc/sysctl.d/99-meet-livekit.conf` ausführen
  und LiveKit neu starten, wenn niemand im Meeting ist.
- `TLS handshake failed: tls: first record does not look like a TLS handshake` und
  Ähnliches am Relay-Port 5349 kommen von Scan-Programmen aus dem Internet, die offene
  Ports mit falschem Protokoll abfragen.
- `Starting TURN server` und `starting LiveKit server` stehen nach jedem Neustart, etwa
  wenn der Hook nach einer Zertifikats-Verlängerung LiveKit neu startet.

### Update einspielen

1. Lokal alles committen und auf GitHub pushen. Das Paket enthält nur Committetes; so
   gibt es jeden Stand, der auf dem Server läuft, auch im Repository. Bei einer Änderung,
   die jemand sieht oder merkt, vorher die Versionsnummer erhöhen (siehe
   [Versionsnummer](#versionsnummer)).
2. Im Projektordner das Paket schnüren und hochladen wie in Schritt 4 (die drei Zeilen mit
   `git archive`, `scp`, `del`).
3. Auf dem Server:

   ```
   tar -xzf /tmp/meet.tar.gz -C /opt/meet --no-same-owner && rm /tmp/meet.tar.gz
   ```

4. Nur wenn sich `deploy/nginx-meet.conf` geändert hat, die Datei auch nach nginx kopieren
   und nginx neu laden:

   ```
   cp /etc/nginx/sites-available/meet-tnickel-ki.conf /tmp/meet-nginx-vorher.conf
   install -o www-data -g adm -m 0640 /dev/null /var/log/nginx/meet_access.log
   cp /opt/meet/deploy/nginx-meet.conf /etc/nginx/sites-available/meet-tnickel-ki.conf
   nginx -t && systemctl reload nginx
   ```

   Meldet `nginx -t` einen Fehler, läuft nginx mit der alten Datei weiter (neu laden wird
   nicht ausgeführt). Die vorherige Fassung zurückholen, dann ist der alte Zustand wiederhergestellt:
   `cp /tmp/meet-nginx-vorher.conf /etc/nginx/sites-available/meet-tnickel-ki.conf && nginx -t`.
5. Das Backend neu bauen und starten:

   ```
   cd /opt/meet && docker compose up -d --build --no-deps app
   ```

`--no-deps app` baut und startet nur den Container `app`; `livekit` bleibt unangetastet.
Teilnehmer eines laufenden Meetings bleiben mit dem Meeting-Server verbunden, nur für
ein paar Sekunden kann niemand neu beitreten. Wer in der Verwaltung angemeldet war, muss
sich danach neu anmelden: Die Anmeldungen gelten immer bis zum Neustart des Backends.
Lieber machen, wenn kein Meeting läuft. `.env` und die Daten bleiben unberührt.

6. Prüfen, ob die neue Fassung läuft:

   ```
   curl -s https://meet.tnickel-ki.de/api/health
   ```

   Erwartet: `{"ok":true,"version":"0.3.0","build":"…"}`. `build` muss die Nummer des
   Commits sein, den du eingespielt hast; lokal zeigt `git log --oneline -1` dieselbe
   Nummer. Steht noch die alte, lief Schritt 5 nicht bis zum Neustart: Protokoll von `app`
   lesen (`docker compose logs --tail=50 app`). Auf der Anmeldung der Verwaltung und in
   der Startzeile des Protokolls steht dieselbe Angabe.

Vorher lokal `npm test` und `npm run test:e2e` laufen lassen: Sind beide grün, ist die
neue Version einmal komplett durchgespielt.

**Zurück auf den Stand davor:** Ein Paket lässt sich aus jedem Commit schnüren – in Schritt 4
statt `HEAD` die Nummer des früheren Commits einsetzen, `git log --oneline` zeigt sie –,
dann Schritt 2 bis 6 wiederholen. Für Commits vor `4d1997e` (bis 13.12.2026) gehört ans Ende
noch `-- . ":(exclude)doc"`, denn sie kennen die Regel für `doc/` noch nicht. Verpackt
wurde so ein Rückweg-Paket schon einmal; das Zurückspielen selbst ist noch nicht
durchgespielt.

### Versionsnummer

Jede Fassung von Meet trägt zwei Angaben, die zusammen sagen, was läuft:

| Angabe | Beispiel | Wo sie herkommt |
|---|---|---|
| Die Nummer | `0.3.0` | steht von Hand in `package.json`, im Feld `version` |
| Der Stand | `1a2b3c4` | die ersten sieben Zeichen der Commit-Nummer. git schreibt sie beim Schnüren des Pakets nach `build.json`; in `.gitattributes` steht dafür `build.json export-subst` |

Die Nummer sagt, welche Fassung gemeint ist. Der Stand sagt ganz genau, welcher Quelltext
läuft, auch wenn die Nummer vergessen wurde: Er ändert sich mit jedem Commit von selbst.

**Nummer erhöhen**, wenn sich etwas ändert, das jemand sieht oder merkt – eine neue
Funktion, ein anderer Ablauf, eine Korrektur. Rein technische Änderungen (Kommentare,
Anleitung, Tests) brauchen keine neue Nummer:

```
npm version 0.4.0 --no-git-tag-version
```

Das ändert nur `package.json` und `package-lock.json`; committen wie jede andere Änderung.
Ohne `--no-git-tag-version` würde npm zusätzlich ein Tag und einen Commit anlegen.

**Ablesen** lässt sich die Angabe an vier Stellen:

| Wo | Was dort steht |
|---|---|
| Verwaltung (`/admin`): auf der Anmeldung unter „Zur Einstiegsseite", im Dashboard rechts oben neben „Abmelden" | „Meet 0.3.0 · Stand 1a2b3c4" |
| Erste Zeile im Protokoll von `app` nach jedem Start | „Meet 0.3.0 (Stand 1a2b3c4) läuft auf …" |
| `curl -s https://meet.tnickel-ki.de/api/health`, von überall abfragbar | `{"ok":true,"version":"0.3.0","build":"1a2b3c4"}` |
| lokal, im Projektordner | die Nummer steht in `package.json`; `git log --oneline -1` nennt den letzten Stand |

- Die Verwaltung holt die Angabe vom Lebenszeichen des Servers (`/api/health`); die Zeile
  füllt sich einen Augenblick nach dem Öffnen der Seite.
- Die Zustandsprüfung von Docker fragt dieselbe Adresse alle 30 Sekunden ab und sieht nur
  nach, ob die Antwort in Ordnung ist. Version und Stand liest sie nicht.
- Steht nur die Nummer, ohne Stand, läuft das Programm aus dem Arbeitsordner und nicht aus
  einem geschnürten Paket – lokal also. Dort bleibt `build.json` unausgefüllt, das ist
  normal.
- Die Angabe ist öffentlich: Jeder, der die Adresse kennt, kann Versionsnummer und Stand
  abfragen. Mehr sagt das Lebenszeichen nicht.
- Ein Commit, der nur Anleitung oder Tests ändert, muss nicht eingespielt werden: Das
  laufende Programm bleibt dasselbe. Der Stand in der Verwaltung liegt dann hinter dem
  letzten Commit auf GitHub zurück, bis zum nächsten Einsatz. Im Zweifel nachsehen:
  `git log --oneline 1a2b3c4..main` listet die Commits, die dazwischen liegen.

**Einen Stand zuordnen:** Die Nummer aus der Verwaltung oder aus `build` sucht man sich
lokal im `git log` heraus: `git log --oneline -1 1a2b3c4` nennt den Commit mit seiner
Beschreibung, `git show --stat 1a2b3c4` zeigt, welche Dateien er änderte.

### Passwort der Verwaltung ändern

1. Lokal `npm run hash-password` aufrufen, das neue Passwort zweimal eingeben.
2. Auf dem Server in `/opt/meet/.env` die Zeile `ADMIN_PASSWORD_HASH=…` durch die neue
   ersetzen, mitsamt den einfachen Anführungszeichen (siehe Schritt 4).
3. `docker compose up -d`.

Das Rechnen des Hashes braucht rund 0,3 Sekunden und kurz 128 MiB Speicher, die
Anmeldung selbst dauert dadurch spürbar einen Augenblick. Der Container hat dafür kein
Speicherlimit (`docker-compose.yml`), und es dürfen nie mehr als zwei Anmeldungen zugleich
gerechnet werden.

Wer schon angemeldet ist, bleibt es, bis seine Anmeldung abläuft (höchstens 8 Stunden).
Soll sofort jeder abgemeldet sein, zusätzlich `SESSION_SECRET` neu setzen.

### Sicherung

Gesichert werden zwei Dinge: die Meeting-Liste aus dem Docker-Volume und `.env`. Ohne
`.env` sind die Schlüssel weg, dann hilft auch die beste Sicherung der Daten nicht.

```
cd /opt/meet
mkdir -p backups
docker run --rm -v meet-data:/data:ro -v "$PWD/backups":/backup alpine tar czf /backup/meet-data-$(date +%F).tgz -C /data .
cp .env backups/meet-env-$(date +%F) && chmod 600 backups/meet-env-*
```

Täglich um 3:15 Uhr, wie beim AktienAnalysator: `crontab -e` und diese Zeile eintragen.
In der crontab muss `%` als `\%` geschrieben werden.

```
15 3 * * * cd /opt/meet && docker run --rm -v meet-data:/data:ro -v "$PWD/backups":/backup alpine tar czf /backup/meet-data-$(date +\%F).tgz -C /data . && cp .env backups/meet-env-$(date +\%F) && chmod 600 backups/meet-env-* >> /var/log/meet-backup.log 2>&1
```

### Rücksicherung

```
cd /opt/meet
docker compose stop app
docker run --rm -v meet-data:/data -v "$PWD/backups":/backup:ro alpine sh -c 'tar xzf /backup/meet-data-2026-12-13.tgz -C /data && chown -R 1000:1000 /data'
cp backups/meet-env-2026-12-13 .env
docker compose up -d
```

Das Datum durch das der gewünschten Sicherung ersetzen.

## Fehlerbehebung

Erster Anlaufpunkt sind immer die Protokolle: `docker compose logs --tail=100 app` und
`docker compose logs --tail=50 livekit`. Wie man sie liest, steht unter
[Protokoll lesen](#protokoll-lesen).

| Symptom | Ursache und Lösung |
|---|---|
| `https://meet.tnickel-ki.de` erreicht man nicht, Zertifikatsfehler | DNS noch nicht da (Schritt 1), Zertifikat fehlt (Schritt 3) oder nginx lädt die neue Datei nicht: `nginx -t` |
| „Der Meetingserver ist gerade nicht erreichbar…" | LiveKit oder das Backend steht: `docker compose ps`, dann die Protokolle |
| „Kein Meeting mit dieser Zahl gefunden." | Zahl vertippt, oder das Meeting ist älter als 30 Tage |
| „Das Meeting beginnt am …" | zu früh. Der Gast muss bis zum Anfang warten |
| „Dieses Meeting ist beendet." | Zeitraum um oder in der Verwaltung beendet. Neues Meeting anlegen |
| „Dieses Meeting ist voll" | 20 Personen sind drin. Es muss erst jemand verlassen |
| „Zu viele Versuche. Bitte kurz warten." | Begrenzung der Beitrittsversuche, siehe [Regeln und Grenzen](#regeln-und-grenzen). Eine Minute warten |
| „Teilnehmen" bleibt grau, darunter steht „Das Programm der Seite wird noch geladen" | die Programmdatei (654 KB, gepackt rund 180 KB) ist noch nicht ganz da. Bei sehr langsamer Leitung – am 13.12.2026 über ein VPN mit 2 bis 4 KB in der Sekunde – dauert das über eine Minute; Warten hilft, Klicken vorher nicht. Wird die Schaltfläche nach zwei Minuten nicht frei: Seite neu laden oder das VPN abschalten. Im Zugriffsprotokoll von nginx (`meet_access.log`) zeigt sich so eine Leitung als Folge von Zeilen mit `206` bei `/js/app.bundle.js` |
| Auf der Einstiegsseite fehlt der Punkt mit dem Zustand des Meetings | harmlos, der Beitritt leidet nicht darunter. Entweder fragte diese Adresse in der letzten Minute nach mehr als sechs verschiedenen Zahlen (etwa nach vielen Vertippern oder hinter einem Router, hinter dem viele Teilnehmer sitzen) – dann steht `Zustandsabfrage ausgebremst` im Protokoll von `app` – oder der Server antwortete gerade nicht. Die Seite fragt von selbst weiter, meist ist der Punkt nach einer Minute wieder da |
| Anmeldung: „Zu viele Fehlversuche. Bitte … warten" | von dieser Adresse dreimal oder öfter falsch angemeldet. Die Schaltfläche zeigt, wie lange; die Wartezeit endet von selbst |
| Anmeldung: „…pausiert für alle" | jemand rät aus mindestens drei Adressen zugleich (10 Fehler in einer Viertelstunde). Die Pause endet nach höchstens 15 Minuten; laufende Meetings sind nicht betroffen. Die Adressen stehen im Protokoll von `app` („Anmeldung pausiert für alle") |
| Kamera oder Mikrofon bleibt aus, Hinweisband „Folgende Geräte konnten nicht aktiviert werden" | Freigabe im Browser: Schloss-Symbol in der Adresszeile, Kamera und Mikrofon auf „Zulassen", dann im Band „Erneut versuchen" drücken. Geht auch über die Browsereinstellungen |
| Kein Ton, Hinweisband „Ton ist durch den Browser blockiert" | „Ton einschalten" im Band drücken |
| Die Verbindungsanzeige ist orange oder rot | die Leitung dieses Teilnehmers zum Server ist schlecht (siehe [Verbindungsanzeige](#verbindungsanzeige)). Meist hilft ein anderer Platz oder ein anderer Weg ins Internet; zeigt sie bei *allen* Rot, eher der Server oder seine Anbindung: LiveKit-Protokoll ansehen |
| Bei jemandem steht „Verbindung unterbrochen…" | das Netz dieser Person oder der Meeting-Server war weg. Findet sich die Verbindung in rund einer Minute nicht von selbst, „Erneut beitreten" drücken |
| Bild friert ein oder ruckelt | meist das Netz eines Beteiligten. Hängt es bei allen, LiveKit-Protokoll ansehen und prüfen, ob 7882/udp und 7881/tcp offen sind (`ufw status`) |
| Niemand kommt aus einem strengen Netzwerk (etwa einer Firma) rein | dort sind 7881 und 7882 blockiert. Dann bleibt der Relay über 3478 (UDP); ist auch UDP zu, der direkte Weg über TCP 7881. Der Relay über TLS hilft nicht, er ist auf diesem Server wirkungslos (Schritt 5). Prüfen: `ufw status` zeigt 7881, 7882 und 3478, und im LiveKit-Protokoll steht `Starting TURN server` |
| Meeting endet zum Zeitpunkt nicht | solange jemand drin ist, ist das so gewollt; „Beenden" trennt sofort. Ist niemand mehr drin: das Backend läuft nicht oder hat keinen Kontakt zu LiveKit: `docker compose ps` und Protokoll von `app` |
| Im Protokoll von `app` steht eine Meldung zu `ADMIN_PASSWORD_HASH`, `SESSION_SECRET` oder `LIVEKIT_API_KEY` | `.env` unvollständig. Das Backend startet dann absichtlich nicht |
| `app` startet nicht, im Protokoll steht „Meet kann nicht starten" und „ADMIN_PASSWORD_HASH hat nicht die Form …" | der Hash in `.env` ist beschädigt. Meist fehlen die einfachen Anführungszeichen um ihn, und Docker Compose hat alles nach einem `$` ersetzt (Schritt 4). Die Zeile neu aus `npm run hash-password` übernehmen, dann `docker compose up -d` |
| Beim Start warnt Docker Compose: „The ‚…' variable is not set" | ein Wert in `.env` enthält `$`, und Compose hält den Rest für eine Variable. Steht im Hash, sind die Anführungszeichen weg; bei einem andern Wert diesen in einfache Anführungszeichen setzen |
| Port schon belegt | `ss -ltnp` ausführen und die Zeilen mit `7880`, `7881`, `7882` oder `3005` suchen; die letzte Spalte nennt das Programm |
| `app` startet nach einem Update immer wieder neu | Protokoll von `app` lesen (`docker compose logs --tail=50 app`); meist fehlt ein Wert in `.env` |
| `app` steht auf „(unhealthy)", die Seite geht aber | Meet antwortet auf die Zustandsprüfung nicht, innerhalb von 90 Sekunden dreimal. Protokoll von `app` lesen; `docker compose restart app` |
| In der Verwaltung fehlt die Zeile mit der Versionsnummer, oder es steht „Meet 0.3.0" ohne „Stand" | für die Bedienung harmlos. Fehlt die ganze Zeile, konnte die Seite das Lebenszeichen des Servers (`/api/health`) nicht lesen: Seite neu laden. Steht die Nummer ohne Stand, wurde das Paket nicht mit `git archive` geschnürt, etwa von Hand aus dem Arbeitsordner (siehe [Versionsnummer](#versionsnummer)) |

## Sicherheit

- Alles läuft über HTTPS. Das Anmelde-Cookie ist nur über HTTPS gültig und für Skripte
  der Seite nicht lesbar. Sein Name beginnt mit `__Host-`: Diesen Namen nimmt der Browser
  nur von `meet.tnickel-ki.de` selbst an, keine andere Seite auf `tnickel-ki.de` kann ein
  gleichnamiges Cookie unterschieben, das die Anmeldung lahmlegen würde.
- Das Passwort liegt nur als Hash in `.env`: scrypt mit dem Aufwand N = 131072 (128 MiB
  Arbeitsspeicher, rund 0,3 Sekunden je Prüfung). Ein solcher Hash lässt sich auch mit
  schneller Hardware nur teileweise raten. Höchstens zwei Prüfungen laufen gleichzeitig,
  der Speicherbedarf bleibt so begrenzt. Ein Hash mit älterem, schwächerem Aufwand gilt
  weiter; beim Start steht dann eine Warnung im Protokoll.
- **Das Passwort der Verwaltung lässt sich nicht durchprobieren.** Je Adresse (bei IPv6:
  je Adressblock) sind drei Versuche frei; schlagen drei fehl, beginnt eine Wartezeit von
  30 Sekunden, die jeder weitere Fehler verdoppelt – höchstens 15 Minuten. Während der
  Wartezeit prüft der Server das Passwort nicht einmal. Die Entscheidung fällt, bevor
  geprüft wird: Auch wer hundert Anfragen auf einmal schickt, bekommt nur drei Prüfungen.
  Rät jemand aus vielen Adressen zugleich (10 Versuche aus 3 Adressen in einer
  Viertelstunde), pausiert die Anmeldung für alle, ebenfalls höchstens 15 Minuten.
  Kehrseite dieser zweiten Sperre: Wer mindestens drei Adressen hat und es absichtlich
  darauf anlegt, kann dich so immer wieder für eine Viertelstunde von der Anmeldung
  aussperren. Laufende Meetings leiden nicht darunter, und im Protokoll steht es. Die
  Zahlen stehen in `server/app.js` bei `LOGIN_LOCK`. Die Zählung lebt nur im Speicher:
  Nach einem Neustart des Backends ist alles zurückgesetzt.
- **Welche Adresse ein Besucher hat, bestimmt nginx.** Das Backend lauscht nur auf
  localhost und glaubt die von nginx ergänzte Adresse nur, wenn die Anfrage von localhost
  kommt. Käme jemand das Backend direkt erreichen, könnte er keine vorgebliche Adresse
  mitschicken, um eine Begrenzung zu umgehen.
- **Eine Anmeldung gilt nur bis zum Neustart des Backends** (etwa einem Update): Jeder
  Prozess unterschreibt seine Anmeldungen anders.
- Der Browser bekommt nur ein kurzlebiges Zugangstoken: höchstens 10 Minuten gültig und
  nur für das eine Meeting. Der LiveKit-Schlüssel verlässt den Server nie.
- Gespeichert werden nur Zahl, Titel, Zeitraum und Zeitstempel eines Meetings – und, auf
  Wunsch der Verwaltung seit dem 13.12.2026, wer vor seinem Anfang anklopfte: höchstens
  zehn Namen je Meeting mit Uhrzeiten, in derselben Datei, so lange wie das Meeting
  (spätestens 30 Tage nach seinem Ende). Dazu kommt der Chat (Name, Text und
  Uhrzeit, unverschlüsselt in derselben Datei), bis das Meeting endet oder der Verfasser
  eine Nachricht entfernt. Wer die Meeting-Zahl kennt, kann ihn lesen und unter jedem Namen darin
  schreiben, wie im Meeting selbst. Entfernen kann eine Nachricht nur der
  Browser, der sie schrieb: Er hat einen geheimen Schlüssel, der Server nur dessen Hash.
  Ausnahme sind Nachrichten aus Version 0.9.0: Sie haben keinen Schlüssel, der Server prüft
  bei ihnen nicht, wer sie entfernt.
  Die Liste der Teilnehmer, Ton und Bild werden nicht gespeichert.
- **Die Zustandsprüfung der Einstiegsseite ist öffentlich** (der Punkt am Feld mit der
  Zahl): Zu einer Zahl sagt sie, ob es ein Meeting gibt und von wann bis
  wann es gilt – nichts, was ein Beitrittsversuch nicht auch sagte. Titel und die Namen
  der Wartenden sieht nur die Verwaltung. Begrenzt ist sie wie der Beitritt (siehe
  [Regeln und Grenzen](#regeln-und-grenzen)).
- Das Lebenszeichen des Servers (`/api/health`) ist ebenfalls öffentlich und verlangt keine
  Anmeldung. Es sagt nur, dass Meet antwortet, dazu Versionsnummer und Stand (seit dem
  13.12.2026; siehe [Versionsnummer](#versionsnummer)) – nichts über Meetings, Personen
  oder Einstellungen.
- Die Hintergrund-Erkennung läuft vollständig im Browser des Teilnehmers. Ihre Modelle und
  Programmdateien kommen vom eigenen Server, nicht von einem CDN
  (Herkunft: `public/hintergrund/QUELLEN.md`). Ein eigenes Hintergrundbild verlässt das
  Gerät nur als Teil des Videosignals.
- Die Sicherheitsregel der Seite erlaubt zusätzlich WebAssembly (`wasm-unsafe-eval`), weil
  die Erkennung darin steckt. Eingebetteter Skripttext und `eval` bleiben verboten.
  WebGPU (die starke Stufe der Erkennung, seit dem 14.12.2026) braucht an der Regel nichts
  zu ändern: Die Dateien kommen vom eigenen Server.
  Verbindungen darf die Seite nur zu sich selbst und zum Meeting-Server aufbauen.
- Das Protokoll auf dem Server enthält Zeit, Meeting-Zahl und Adresse der Anfrage. Einen
  Namen enthält nur die Zeile über einen Versuch vor dem Anfang eines Meetings. Das
  Zugriffsprotokoll von nginx für Meet (`meet_access.log`, seit dem 13.12.2026 in einem
  eigenen Format) sieht dieselben Anfragen, aber ohne Cookies und ohne den Teil der
  Adresse hinter dem Fragezeichen. Bis dahin erbte Meet das Format der Vorgabe des
  Servers (`with_cookies` in `/etc/nginx/nginx.conf`): Im gemeinsamen `access.log` standen
  das Anmelde-Cookie der Verwaltung und die Zugangstoken der Signalisierung, in denen
  auch der Name steckt.
- **Vor dem ersten echten Einsatz:** die Datenschutzerklärung auf tnickel-ki.de um Meet
  ergänzen. Punkte: Name wird an die anderen übermittelt; wer vor dem Anfang eines
  Meetings anklopft, wird mit Namen im Protokoll des Servers und in der Liste der
  Verwaltung festgehalten; Kamera und Mikrofon nur nach Freigabe; Verarbeitung auf dem
  eigenen Server bei Contabo; Zugriffsprotokoll von nginx mit Adresse, Zeitpunkt und
  Meeting-Zahl.
- Die Meeting-Zahl ist kein Passwort. Ein Einladungslink also so behandeln wie eine
  private Adresse.
- `.env` lokal und auf dem Server geheim halten. Wer den LiveKit-Schlüssel oder das
  `SESSION_SECRET` kennt, kann sich Zugang verschaffen.
- Passwort der Verwaltung lang wählen und im Passwortmanager aufbewahren.

## Einstellungen

Alle Einstellungen stehen in `.env`. Nach einer Änderung auf dem Server: `docker compose up -d`.

| Variable | Lokal | Server | Bedeutung |
|---|---|---|---|
| `BASE_URL` | leer | `https://meet.tnickel-ki.de` | öffentliche Adresse, steht im Meeting-Link |
| `HOST` | `127.0.0.1` | `127.0.0.1` | nur localhost lauschen; nginx leitet weiter |
| `PORT` | 3005 | 3005 | nur ändern, wenn der Port belegt ist; dann auch `deploy/nginx-meet.conf` anpassen |
| `TRUST_PROXY` | `false` | `true` | die echte Adresse der Besucher hinter nginx durchreichen; ohne die sieht das Backend bei allen nur nginx und begrenzt sie gemeinsam. Geglaubt wird die Angabe nur, wenn die Anfrage von localhost kommt, also von nginx auf demselben Server. Sitz nginx woanders, `HOST` so setzen, dass das Backend dort lauscht, und die Zeile `app.set('trust proxy', …)` in `server/app.js` anpassen |
| `DATA_DIR` | leer (= `data`) | leer (= `/app/data` im Container) | Ort der Meeting-Liste, nur lokal relevant |
| `LIVEKIT_URL` | `http://127.0.0.1:7880` | `http://127.0.0.1:7880` | LiveKit aus Sicht des Backends |
| `LIVEKIT_PUBLIC_URL` | `ws://localhost:7880` | `wss://meet.tnickel-ki.de` | LiveKit aus Sicht des Browsers |
| `LIVEKIT_API_KEY` | `devkey` | frei gewählt | muss zu `LIVEKIT_KEYS` passen |
| `LIVEKIT_API_SECRET` | aus `livekit/dev.yaml` | frei gewählt | muss zu `LIVEKIT_KEYS` passen |
| `LIVEKIT_KEYS` | nicht nötig | `<API-Key>: <API-Secret>` | dasselbe Paar, nur für den LiveKit-Container |
| `ADMIN_USER` | `admin` | `admin` | Benutzername der Verwaltung |
| `ADMIN_PASSWORD_HASH` | von `npm run setup` | von `npm run hash-password` | Passwort der Verwaltung als Hash |
| `SESSION_SECRET` | von `npm run setup` | `openssl rand -hex 48` | Schlüssel für die Anmeldung; ändern meldet alle ab |
| `MAX_PARTICIPANTS` | 20 | 20 | 2 bis 20 |

Feste Werte stehen in `server/config.js` bei `limits`: 5 Minuten bis 24 Stunden
Zeitraum, 50 offene Meetings, 8 Stunden Anmeldung, 30 Tage Aufbewahrung.

### Hintergrundbilder anpassen

Die angebotenen Hintergrundbilder liegen in `public/hintergruende/`:

- `verzeichnis.json` liste je Bild die Kennung (`id`), den angezeigten Namen (`name`) und
  die Datei (`datei`). `klein` ist optional das Vorschaubild; fehlt es, wird das große
  Bild dafür benutzt.
- Eigene Bilder für alle Teilnehmer: Bild dorthin legen (PNG, JPG oder WebP, quer,
  ideal 1280 × 720) und in `verzeichnis.json` eintragen. Dateinamen klein geschrieben,
  mit Bindestrichen, ohne Umlaute.
- Die sechs mitgelieferten Bilder sind am Rechner berechnet. `npm run hintergruende`
  erzeugt sie neu.

Der Weichzeichner zeigt als Vorschau das erste Bild der Liste unscharf.

Die Dateien der Erkennung liegen in `public/hintergrund/`:

| Datei | Stufe | Größe | gehört ins Repository |
|---|---|---|---|
| `selfie_segmenter.tflite` | klein | 250 KB | ja |
| `selfie_multiclass.tflite` | fein | 16,4 MB | ja |
| `wasm/` (WebAssembly von MediaPipe) | klein und fein | 9,4 MB | nein, kopiert `npm run build` |
| `modnet_fp32.onnx` | stark | 25,9 MB | ja |
| `ort/` (ONNX Runtime Web 1.22.0, WebGPU) | stark | 22,3 MB | nein, kopiert `npm run build` |
| `litematte/` (Modell, WebAssembly von TensorFlow.js) | LiteMatte | 4,3 MB | nein, kopiert `npm run build` |
| `rvm_mobilenetv3_fp32.onnx` | Robust Video Matting | 15 MB | ja |
| `twilio/` (Modell, WebAssembly) | Twilio | 4,9 MB | nein, kopiert `npm run build` |
| `lizenzen/` | alle | – | ja (Lizenztexte) |

Der Browser lädt die Dateien erst, wenn jemand einen Hintergrund wählt, und nur die des
Filters, mit dem er rechnet. Die Programmteile von LiteMatte und Twilio liegen dafür in eigenen
Stücken (`public/js/hintergrund-….bundle.js`). Für den Server braucht
das nichts Weiteres; die kopierten Dateien entstehen beim Bauen des Docker-Images. nginx
packt seit dem 14.12.2026 auch `application/wasm` (`deploy/nginx-meet.conf`): Auf dem Server
gilt das, sobald die geänderte Datei dort eingespielt ist.
**Achtung:** Die Modelle `modnet_fp32.onnx` (26 MB), `selfie_multiclass.tflite` (16 MB) und
`rvm_mobilenetv3_fp32.onnx` (15 MB) liegen im Git. Ein neuer Klon und das
Paket für den Server (`git archive`) sind entsprechend größer. Herkunft der Dateien:
`public/hintergrund/QUELLEN.md`.

## Aufbau

```
server/            Backend: Anmeldung, Meetings, Zugangstoken, automatisches Beenden
  app.js           Schnittstellen und Seiten
  meetings.js      Zeitfenster, Name, Meeting-Zahl, wer vor dem Anfang anklopfte
  scheduler.js     schließt Meetings nach Ablauf des Zeitraums, sobald niemand mehr drin ist
  livekit.js       Räume anlegen, zählen, löschen, Token ausstellen, das Ende des Meetings in den Raum geben
  auth.js          Passwort-Hash und Anmeldungssitzung
  limiter.js       Zeitfenster-Limits je Adresse (Beitritt, Zustandsprüfung), Begrenzung auf verschiedene Zahlen, Adressblock bei IPv6
  lockout.js       Wartezeiten nach fehlgeschlagenen Anmeldungen, Sperren nach falschen Meeting-Zahlen, Pause bei Raten aus vielen Adressen
  logger.js        Protokoll mit Zeitstempel und Ebene
  version.js       Versionsnummer (aus package.json) und Stand (aus build.json)
src/client/        Quelltext der Seiten, wird nach public/js/ gebündelt
  app.js           Einstiegsseite, Meeting-Raum, Bedienung
  connection.js    Verbindungsqualität: Antwortzeit und Paketverlust lesen, bewerten, glätten
  tiles.js         rechnet Größe und Zahl der Kacheln für das Fenster
  shortcuts.js     Tastaturkürzel: welche Taste bewirkt was, Aufschrift am Mac
  level.js         Aussteuerung des Mikrofons für die Anzeige im Gerätefenster
  background.js    Hintergrund: Auswahl, Speichern, Verwaltung der Erkennung
  hintergrund/     die Erkennung selbst, eigenes Bündel, wird erst bei Bedarf geladen:
                   index.js (Einstieg, fertige Lösungen), transformer.js (Kette Bild für Bild, Wahl der Stufe),
                   stufe.js (welche Stufe dieser Rechner schafft, reine Logik), kurztest.js
                   (misst die Grafikkarte), modnet.js (MODNet und Robust Video Matting),
                   mediapipe.js (MediaPipe auf dem Prozessor), verfeinerung.js (Kante,
                   Zeitglättung, Entmischen, Zusammensetzen)
  copy.js          Link kopieren mit Bestätigung an der Schaltfläche (Raum und Verwaltung)
  chat.js, messages.js, rejoin.js, devices.js, admin-list.js, ui.js
                   die übrige Logik der Seiten, je Datei ohne Anzeige und im Node testbar
public/            Einstiegsseite, Meeting-Raum, Verwaltung, Stylesheet
  hintergrund/     Modelle, WebAssembly (kopiert) und Lizenztexte der Hintergrund-Erkennung
  hintergruende/   angebotene Hintergrundbilder mit verzeichnis.json
scripts/           Setup, lokaler Start, Bündeln, Passwort-Hash, Hintergrundbilder
test/              Einheitstests (npm test)
  e2e/             Bildschirm-Tests im echten Browser (npm run test:e2e, npm run test:bilder)
livekit/           dev.yaml für lokal, prod.yaml für den Server
deploy/            nginx-Seite, nginx-Begrenzungen, Zertifikat-Hook, Vorlage für .env
doc/               diese Anleitung, Bilder in doc/bilder/ (bleiben beim Schnüren draußen)
build.json         Vorlage für den Stand; git füllt sie beim Schnüren des Pakets aus
Dockerfile, docker-compose.yml   Betrieb auf dem Server
```

## Noch nicht geprüft

Was auf dem Server geprüft ist, steht unter [8. Alles prüfen](#8-alles-prüfen) und im
Absatz danach (13.12.2026). Alles unten Stehende wurde noch nie mit echten Geräten, in
einem echten strengen Netz oder über längere Zeit ausprobiert, nur mit künstlichem Bild
und Ton in unsichtbaren Chrome-Fenstern.

- **Robust Video Matting auf einer echten Grafikkarte**, seit 0.14.0 die Vorgabe. Geprüft ist es nur
  auf dem Prozessor und auf einer nachgebildeten Grafikkarte (gleiche Ergebnisse); wie schnell es auf
  einer echten läuft, ist offen. Ob die Grenzen von „Standard" (Kurztest 300 GFLOP/s, 25 ms je Bild)
  gut liegen, zeigt erst der Betrieb auf verschiedenen Karten.
- **Die feine Stufe (0.8.0) auf einer echten Grafikkarte.** Entwickelt und gemessen ist sie
  auf einem Rechner ohne Grafikkarte; wie schnell sie auf welcher Karte läuft, ist offen. Ist
  sie zu langsam, schaltet die Erkennung auf die kleine Stufe.
- **Hintergrund-Erkennung mit einer echten Kamera.** Im Browser-Test ist die Person eine
  gezeichnete Figur mit Hautton, Haaren und Pullover. Vor dem Weichzeichner bleibt sie
  unverändert, vor einem Hintergrundbild steht sie weiter im Bild. Mit der schwachen Stufe
  (MediaPipe) schimmert sie an den Rändern halb durch, denn eine Zeichnung ist für die
  Erkennung kein echter Mensch; der gezeichnete Pullover gilt ihr gar nicht als Person. Die
  starke Stufe (MODNet) nimmt die ganze Figur. Mit echten Menschen ist die Erkennung am
  14.12.2026 nur am Rechner geprüft, außerhalb des festen Tests: an vier Videos und einem
  Foto (1280 × 720, darunter ein Hochformat), auf einer RTX 4070 und auf einer kleinen
  AMD-Grafikeinheit. Ergebnis: Die starke Stufe lässt Haare und Kanten sauber stehen; die
  schwache bleibt grober und schneidet feines Haar ab. Das Flackern an ruhigen Kanten sank
  in beiden Stufen um 41 bis 73 %. Nicht geprüft ist, wie sich das live anfühlt: Brille,
  bewegte Hände, mehrere Personen, Gegenlicht, dunkle Räume, und wie schnell die starke
  Stufe auf anderen Grafikkarten ist als den beiden gemessenen.
- **Docker und der Server auf Dauer.** Gebaut, gestartet und mit zwei Personen in einem
  Meeting geprüft sind die Container am 13.12.2026, ebenso die nginx-Dateien und der
  Hook. Nicht gemessen: der Speicherbedarf über Stunden, mehr als zwei Personen gleichzeitig, ein
  Neustart des ganzen Servers (ob Container, nginx und der Zeitdienst von selbst wieder
  laufen).
- **Sicherung, täglicher Sicherungsauftrag und Rücksicherung auf dem Server**
  (Abschnitte unter „Im Betrieb").
- **Der Schutz der Anmeldung im Ernstfall.** Auf dem Server geprüft ist der Ablauf: Drei
  falsche Anmeldungen führen zur Wartezeit, das richtige Passwort gilt in ihr nicht,
  danach klappt die Anmeldung wieder. Wer schneller als alle 10 Sekunden versucht, wird
  von nginx abgewiesen, bevor die Anwendung zählt. Eine von außen mitgeschickte
  vorgetäuschte Absenderadresse ignoriert die Anwendung. Nicht ausgelöst wurde auf dem
  Server der Angriff aus vielen Adressen zugleich („Anmeldung pausiert für alle") und
  der Ansturm mit fünfzig gleichzeitigen Anfragen. Beides ist nur im Test mit gemeldeten
  Adressen geprüft: 50 gleichzeitige Anfragen von einer Adresse bekommen drei Prüfungen,
  30 gleichzeitige aus zehn Adressen zehn und danach Pause für alle.
- **Der Punkt auf der Einstiegsseite mit vielen Teilnehmern hinter einem Router.** Geprüft
  ist er im Test mit einer Adresse: alle vier Lagen, der Wechsel auf grün von selbst und
  die Begrenzung (die siebte verschiedene Zahl einer Minute bekommt keine Antwort). Nicht
  gemessen: ein Büro, in dem von derselben Adresse aus mehr als sechs verschiedene
  Meetings in einer Minute geöffnet werden, oder ein Handy, das beim Wechsel zwischen WLAN
  und Mobilfunk die Adresse wechselt. Im Zweifel fehlt dann der Punkt; der Beitritt ist
  davon nicht betroffen.
- **Die Einstiegsseite auf einer wirklich langsamen Leitung.** Im Test lädt die Seite mit
  80 KB in der Sekunde (Drossel des Test-Browsers): Die Schaltfläche bleibt gesperrt, ein
  Druck auf Enter lädt nicht neu, das Getippte bleibt, und nach dem Laden klappt der
  Beitritt. Der echte Fall vom 13.12.2026 – ein VPN mit 2 bis 4 KB in der Sekunde, das
  jede Übertragung nach 60 Sekunden abbrach – ist danach nicht noch einmal ausprobiert
  worden. Mit der gepackten Programmdatei (rund 180 KB statt 654 KB) dauert das Laden auf so
  einer Leitung 45 bis 80 Sekunden. Ob Ton und Bild über so ein VPN durchkommen, ist
  offen: Bis dahin kam niemand so weit.
- **Echte Kameras, Mikrofone und Headsets.** Im Test ist der Ton stumm und das Bild
  gezeichnet. Deshalb wurde auch nie ausgelöst: die Hervorhebung dessen, der gerade
  spricht (farbiger Rand an der Kachel).
- **Ein zweites Gerät wählen** unter „Geräte" (etwa von der Laptop-Kamera auf eine
  Webcam wechseln): im Test gibt es je Art nur das eine Kunstgerät.
- **„Ton ist durch den Browser blockiert".** Manche Browser (vor allem das iPhone)
  spielen Ton erst nach einem Klick ab. Im Test ist Ton sofort erlaubt.
- **Die Verbindungsanzeige auf echten Netzen.** Rechnen und Färben ist im Browser-Test
  geprüft, mit künstlich verschlechterter Statistik (220, 450, 800 ms; 10 % Verlust).
  Ob die Grenzen von 150, 300 und 600 ms im Alltag gut passen, zeigt der Einsatz über
  WLAN und Mobilfunk.
- **Ein echter Netz-Wechsel bei einem Teilnehmer** (WLAN weg, Handy wechselt ins
  Mobilfunk). Geprüft ist das Gleiche auf anderem Weg: der Meeting-Server wird neu
  gestartet, und eine Person wird vom Server getrennt. Beides übersteht die Seite von
  selbst.
- **Die kleinere Bildstufe bei wirklich knapper Leitung.** Dass der Meeting-Server einem
  Teilnehmer mit schwacher Leitung von selbst eine kleinere Stufe gibt, ist in LiveKit
  eingebaut und eingeschaltet, aber nie beobachtet worden: Auf dem eigenen Rechner gibt
  es keinen Engpass, und die Drossel der Test-Werkzeuge erreicht die Leitung für Ton und
  Bild nicht. Gemessen ist nur das Umfeld (13.12.2026): Die Stufen liegen beim Server an,
  der Wechsel nach Kachelgröße funktioniert, und wird eine große Stufe beim Sender
  gedrosselt, bekommen die Zuschauer nach rund einer halben Minute die kleinere. Eine
  Kamera mit drei Stufen (720p) stand nur als nachgebautes Kunstgerät in einer einmaligen
  Messung; der feste Test prüft zwei Stufen (Kamera 640 × 360). Ob der Sender bei wenig
  Upload auch die Auflösung innerhalb einer Stufe senkt (so die Voreinstellung der
  Bibliothek), wurde nicht beobachtet: In der Messung sank zuerst die Bildrate.
- **Neustart des Backends während eines laufenden Meetings** (etwa beim Update). Die
  Teilnehmer sollten verbunden bleiben, weil Ton und Bild am Meeting-Server vorbeilaufen;
  gemessen wurde es nicht.
- **Firefox, Safari, iPhones und Android-Geräte.** Getestet wurde nur in einem
  Chromium-Browser (gleiche Technik wie Chrome und Edge). Das Handylayout ist nur in
  Fenstern in Handigröße ausgemessen, mit 1 bis 5 Personen und künstlichem Bild, nicht
  auf einem echten Gerät. Dort offen: die Bildschirmtastatur beim Chatschreiben, das
  Drehen des Geräts, die Adressleiste, die beim Scrollen ein- und ausblendet, und echte
  Kameras, die hochkante Bilder liefern. Das gilt auch für den Hintergrund: wie viel
  Rechenzeit er auf einem älteren Handy kostet, ist ungemessen, und ob sein Handybrowser
  WebGPU für die starke Stufe hat (die schwache braucht es nicht). Hochkante Kamerabilder
  selbst sind am Rechner geprüft: Beide Stufen rechnen im Hochformat. (Dabei kam am
  14.12.2026 ein Fehler der neuen Nachbearbeitung zum Vorschein: Bei einer Bildbreite, die
  nicht durch 4 teilbar ist – etwa 674 Pixel –, lud sie die Deckkraft gar nicht ein. Behoben.
  Ein fester Test dafür gibt es nicht: Die Nachbearbeitung braucht einen Grafikkontext, den
  es im Node nicht gibt.)
- **Der Relay-Dienst in einem echten strengen Netz.** Dass der Relay über UDP (3478) Ton
  und Bild trägt, ist von außen erzwungen und gemessen (13.12.2026). Nicht gemessen ist
  ein echtes Firmennetz. Der Relay hilft dort nur, wenn das Netz UDP zu 3478 durchlässt;
  der Relay über TLS wirkt nicht (Schritt 5).
- **Auslastung des Servers** mit 20 Personen gleichzeitig. Im Test waren 20 Personen nur auf
  dem eigenen Rechner in einem Meeting, mit künstlichem Bild.
- **Die Abfrage bei `npm run hash-password`**, wenn du das Passwort von Hand eintippst.
  Getestet wurde nur die Variante mit weitergereichter Eingabe.
- **Der Dateiauswahl-Dialog für ein eigenes Hintergrundbild** und die Ablehnung eines
  zu großen Bilds (über 25 MB). Getestet wurde der Weg vom gewählten Bild bis zum
  fertigen Hintergrund, nicht das Fenster des Browsers.
- **Das Auswahl-Fenster beim Bildschirm teilen** (Fenster, Tab oder Bildschirm) und
  eine echte Bildschirm-Aufnahme. Getestet wurde der Weg im Programm mit einem
  künstlichen Bild als Bildschirm.
- **Der Ton beim Bildschirm teilen mit echtem Ton.** Im Test liefert der geteilte
  Bildschirm eine stumme Tonspur. Geprüft ist, dass sie als eigene Spur mitgeht, bei den
  anderen ankommt und mit dem Teilen endet. Ob ein echter Browser den Ton mitliefert,
  hängt an seinem Häkchen („Auch Systemaudio teilen"); Firefox etwa kann es am Handy
  nicht, und die Seite teilt dann ohne Ton weiter. Ob ein Ton hörbar ankommt, zeigt erst
  ein echtes Video im geteilten Tab.
- **Das echte Vollbild.** Der fensterlose Test-Browser verweigert Vollbild, deshalb ist
  dort nur der Ablauf nachgebildet und geprüft: Schaltfläche, Doppelklick, Kürzel,
  Umschalten, der Hinweis bei Ablehnung. Wie das Bild im Vollbild aussieht (mittig auf
  Schwarz, in seinem Seitenverhältnis), ist nur an der Stilvorlage geprüft. Einmal am
  Computer ansehen.
- **Die Mikrofon-Anzeige mit einem echten Mikrofon.** Im Test schaltet ein Klanggenerator
  das Kunstmikrofon laut und still. Wo die Schwelle zwischen „still" und „nimmt auf" bei
  echtem Rauschen und leiser Stimme liegt, ist geschätzt (−40 dB).
- **Die Tastaturkürzel auf anderen Tastaturen und Browsern.** Geprüft ist das Erkennen
  der Tasten nach ihrer Lage, auch mit AltGr; ob der Browser jedes Kürzel wirklich an die
  Seite durchlässt, ist nur im Test-Chromium geprüft. Ob Strg + Umschalt + B, C, F und V
  im Firefox, in Edge oder am Mac frei sind, zeigt der erste Versuch.
- **Ton und Bild nach einer längeren Trennung.** Im Test dauerte der Ausfall des
  Meeting-Servers rund eine Minute, danach kam jede Person per „Erneut beitreten" zurück.
- **Die Bildschirmtastatur am Handy.** Ob das Eingabefeld sichtbar bleibt, während die
  Tastatur eingeblendet ist (Einstieg, Chat, Verwaltung), lässt sich im unsichtbaren
  Testbrowser nicht nachstellen. Beim ersten Versuch am Handy darauf achten: Bleibt das
  Feld hinter der Tastatur versteckt, ist das ein Punkt zum Nachbessern.
- **Mit Tastatur und Vorlesegerät bedienen.** Die Reihenfolge der Tab-Taste ist
  aufgeräumt, der Fokus deutlich sichtbar, alle Schaltflächen und Felder tragen Namen.
  Mit einem echten Vorlesegerät wurde nichts durchgegangen.

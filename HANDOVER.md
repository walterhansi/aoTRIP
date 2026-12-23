# aoREISEN – Übergabe

Reise- und Tourenarchiv. Planen am PC, nachschlagen am Handy (PWA auf GitHub Pages).

## Aufbau
- `index.html`, `app.js`, `style.css`: eine App für Ansicht **und** Planer. Der Planer ist nur aktiv, wenn `server.py` läuft (`/api/ping`). `?viewer` an der Adresse zeigt die Gäste-Ansicht.
- `gpx.js`: GPX lesen, Länge/Höhenmeter/Profil, Dauer schätzen (Rennrad km/25 + hm/900, Tourenrad km/18 + hm/700, Wandern DIN 33466, Bergtour 3 km/h waagrecht, 250 hm/h auf, 400 hm/h ab, City km/3,5).
- `crypto.js`: PIN → PBKDF2 → AES-GCM. Schlüssel (nicht auslesbar) in IndexedDB, PIN einmal je Gerät.
- `server.py`: lokaler Planer-Server, Port 8780, nur 127.0.0.1. API: `PUT /api/data`, `POST /api/upload`, `POST /api/publish` (git add/commit/push, entfernt vorher verwaiste Fotos/GPX).
- `sw.js`: Offline-Speicher für Programm, Daten, Fotos, GPX. Karten-Kacheln werden nicht gemerkt.
- `data/data.json` + `data/photos`, `data/gpx`: alle Inhalte.
- `start-aoREISEN.bat`: startet den Planer (Doppelklick, Verknüpfung auf dem Desktop).

## Entscheidungen von Alfred
- Eintragsarten (Ziel): Rennrad, Tourenrad, Wandern, Bergtour, City, Reiseziel, Campervan-Reiseziele, Reisen mit Ort+Unterkunft, Sehenswürdigkeiten. **Stand jetzt gebaut: nur Tagestouren (Rennrad, Tourenrad, Wandern, Bergtour, City) mit optionalem Übernachtungsziel.** Der Rest wird danach gemeinsam entwickelt.
- Reisen: Einträge einer Reise zuordnen, nach Tagen geordnet, Gesamtkarte der Reise.
- Campervan: ein Fahrzeug (Höhe, Länge, Breite, Gewicht); Orte aus OpenStreetMap entlang der GPX-Strecke (öffentliche Toiletten, Bäckereien/Cafés, Supermärkte), Stellplätze; Park4Night-Import macht Claude auf Befehl selbst.
- Status: Idee, geplant, gebucht, erledigt. Nur Status, keine Termine. Nachher: Datum, Bewertung, Notiz, tatsächlich gefahrene GPX.
- Strecken: beliebige GPX hochladen (auch aus Rennrad Hoamat, nichts automatisieren), mehrere je Eintrag.
- Startpunkt für Anfahrt: Moosburg 85368, Fahrzeit mit Auto über OSRM, einmal beim Planen berechnet und gespeichert.
- Private Felder (Adresse, Telefon, Buchungsnummer, Preis, Lage der Unterkunft): per PIN verschlüsselt in `data.json`.
- Karte umschaltbar (Standard/Topo/Satellit); offline nur Texte, Listen, Fotos.
- Filter nur Textsuche, Art, Status. Kein Druck. Keine Schwierigkeitsangabe.
- Bearbeiten nur am PC; „Veröffentlichen“ = git push. Backup = GitHub-Verlauf.
- Gäste: Link zum ganzen Archiv; einzelne Reise teilen kommt mit den Reisen.

## Nachtrag 2026-12-22 (Reiseziel, eigene Felder, volle Breite)
- Art **Reiseziel**: Pflicht ist ein Ort (Suche über OpenStreetMap/Nominatim, `place` = Name, Lat, Lon). Jede Art darf auch ohne GPX nur einen Ort haben. Anfahrt wird vom Ort gerechnet.
- **Tourenvorrat**: beim Reiseziel beliebig viele GPX, je Tour eigene Art (`track.type`) für die Dauerschätzung. In der Ansicht erscheint nur die angetippte Tour auf der Karte.
- **Eigene Felder** (`entry.fields`): Text, Liste, Link, Bild, frei sortierbar. Befüllen per Drag and Drop auf die Editor-Seite (Text/Link/Bild aus Blogs, auch GPX- und Bilddateien); Drop auf ein vorhandenes Feld hängt Text an. Bilder gehen über `POST /api/fetch?url=` (nur öffentliche Adressen), werden verkleinert, mit dem PIN-Schlüssel verschlüsselt und als `data/priv/*.bin` gespeichert; Gäste sehen sie nicht. Text-, Listen- und Link-Felder sind öffentlich.
- Seitenbreite: keine Begrenzung mehr, Detail und Editor laufen in Spalten (CSS Grid).
- `server.py --port N` für Tests; Tests nie im echten `data`-Ordner (Kopie unter dem Scratchpad nehmen).

## Aktualisierung der PWA (Stand 2026-12-22, noch nicht veröffentlicht)
Entscheidung von Alfred: erst veröffentlichen, wenn der Planer stabil ist; danach laufend Verbesserungen, die sich auf dem Handy bequem einspielen.
- `server.py` setzt beim „Veröffentlichen“ (`stamp_version`) eine Versionsnummer = Prüfsumme der Programmdateien (index.html, app.js, gpx.js, crypto.js, style.css, manifest, leaflet/, icons/, sw.js ohne Versionszeile) in `sw.js` (`const VERSION … // @@VERSION@@`) und `version.json`. Nur wenn sich das Programm geändert hat, ändert sich die Nummer. Reine Inhaltsänderungen (data/) lösen kein Programm-Update aus.
- `sw.js`: Programm in `ar-shell-<VERSION>` (beim Install mit `cache: 'reload'` geladen, nie halb alt), Inhalte in `ar-media` (überleben Updates). Neue Version wartet (kein skipWaiting).
- `app.js` (`setupServiceWorker`): prüft beim Zurückkehren in die App und stündlich. Neue Version fertig → Hinweis „Jetzt aktualisieren“ (lädt danach neu). Wartet beim frischen Öffnen schon eine, wird sie sofort genommen. Startseite zeigt Version und „Nach Update suchen“.
- Nie `sw.js` von Hand auf eine Nummer setzen; `dev` bleibt im Arbeitsordner stehen.
- GPX-Download: Knopf „⬇ GPX herunterladen“, Dateiname „Titel - Tourname.gpx“, funktioniert offline (Datei liegt im Offline-Speicher). Android legt sie unter Downloads ab, Alfred öffnet sie dort mit einer Karten-App.

## Tourenvorrat: Verknüpfungen und Links
- `entry.linkedTours` (nur Reiseziel): IDs vorhandener Tagestouren, Verweis statt Kopie. Alfred hat „bei Verknüpfung bleiben“ entschieden. In der Tagestour zeigt „Vorgeschlagen bei“ zurück. Beim Löschen einer Tour werden Verweise bereinigt.
- `entry.tourLinks` (nur Reiseziel): Links zu Touren auf anderen Seiten (Komoot, Outdooractive …) mit Name, Art, optional km/hm. Im Vorrat öffnet ein Eintrag mit ↗ die Seite in neuem Tab. Link aus der Adresszeile oder von einer Seite auf den Link-Bereich ziehen legt einen Eintrag an.

## Planungsgrundlage bei Tagestouren
Auch Rennrad/Tourenrad/Wandern/Bergtour/City können Links (`e.tourLinks`, gleiche Struktur wie beim Reiseziel) als „Planungsgrundlage“ tragen, z. B. eine Komoot-Tour. Editor: Block unter „Strecken“ (ohne Typwahl, Typ = Eintragstyp); Ansicht: Block „Planungsgrundlage“ vor der Karte. Link bleibt auch nach GPX-Upload stehen.

## Direkt bearbeiten in der Ansicht
Im Planer (Editor-Modus) sind Kurzbeschreibung, Notizen sowie bei jedem eigenen Feld Überschrift, Text, Listenpunkte und Linknotiz in der Detailansicht anklickbar (`inl()` in app.js): Klick → Textfeld, Verlassen oder Strg+Enter speichert sofort (PUT /api/data), Esc verwirft. Linktext/Adresse über ✎. Gäste/Handy sehen weiter nur Text. Bilder, Karte, Strecken, Titel weiter über „Bearbeiten“.

## Parkplätze
`e.parking = [{id,name,url,note}]`, Block `parkingBox(e)` direkt unter dem Titel. Planer: Google-Maps-Link + Name einfügen („+ Parkplatz hinzufügen“), Name/Hinweis direkt anklickbar, Entfernen. Handy/Gäste: „In Karten-App öffnen“ (öffnet Google Maps) und „Link kopieren“. Wird sofort gespeichert.

## Gestaltungsregel: Wichtiges und Details trennen
Wichtig = groß/kräftig (Titel, Kurzbeschreibung, Kennzahlen, Karte). Details = kleiner, grau, ruhig (Parkplätze, Notizen, eigene Felder, Links, Packliste). Bei jeder neuen Funktion einordnen und so gestalten. Parkplatzblock ist bewusst klein; Kurzbeschreibung 1.3rem.

## Farbschema (22.12.2026)
Vorgabe von Alfi: Dunkelgrau #6E6E6E, Gelbgrün #BAFF39, Weiß. Kopfzeile dunkelgrau, Gelbgrün als Hervorhebung (Hauptknöpfe, aktive Filter, Status „Geplant“, Monate, Kennzahlen-Strich), Text immer dunkel auf Gelbgrün (Kontrast). Dunkelmodus: fast schwarzes Grau, Gelbgrün als Akzent. Tag-Farben je Art entfallen (neutral). Kartenlinien bleiben blau/orange (Sichtbarkeit auf der Karte). Icons neu (grau mit gelbgrünem Berg).

## Umbenennung (22.12.2026)
Die App heißt jetzt **aoTRIP** (vorher aoREISEN): Titel, Kopfzeile, Manifest, Meldungen, Startdatei `start-aoTRIP.bat`, Desktop-Verknüpfung `aoTRIP.lnk`. Bewusst unverändert (intern): Ordner `aoreisen`, IndexedDB `aoreisen`, PIN-Prüfwert `'aoreisen'`, Repo-Name – sonst würde der PIN ungültig. Ältere Abschnitte in dieser Datei sagen noch aoREISEN.

## Strecken-Schaltflächen (BikeRouter, neue GPX)
`trackButtons(owner,t,type)` neben dem GPX-Download: „In BikeRouter öffnen“ (bikerouter.de, bis zu 99 Wegpunkte der Strecke per `lonlats`, Profil: Rennrad fastbike, Tourenrad trekking, Wandern/Bergtour hiking-mountain; der Router plant daraus neu) und – nur im Planer – „Neue GPX laden“ (ersetzt Datei und Kennzahlen der Strecke, Name/Art/Status bleiben, Anfahrt wird bei der ersten Plan-Strecke neu berechnet; alte Datei räumt „Veröffentlichen“ auf).

## Schrift
Gesamte App: Atkinson Hyperlegible **Next** (OFL, Braille Institute), lokal in `fonts/` (Latin, 400/500/600/700, Lizenz `OFL.txt`), per @font-face eingebunden, im Offline-Speicher (sw.js) und im Versions-Hash. Überschriften nutzen dieselbe Schrift (fett). Das Brand-„ao“ ist auf Versalhöhe skaliert (`.brand-ao`, 1.32em, auf Atkinson Next abgestimmt) und muss bei neuer Schrift neu abgestimmt werden.

## Veröffentlicht (22.12.2026)
GitHub: https://github.com/walterhansi/aoTRIP (öffentlich, Branch main), Pages: https://walterhansi.github.io/aoTRIP/ . Weitere Änderungen: im Planer „Veröffentlichen“ (stempelt Version, commit, push). Das Repo ist öffentlich, damit Pages kostenlos läuft; Inhalte (Touren, Notizen, Parkplatz-Links, Heimatort) sind lesbar, Private Angaben nur verschlüsselt (PIN).

## Gesamtverschlüsselung (22.12.2026)
Entscheidung von Alfi: ganze App per Passwort geschützt, Trennung öffentlich/privat zurückgenommen.
- Planer (PC, localhost): arbeitet mit lesbaren Dateien in `data/` (per .gitignore NICHT auf GitHub). Adresse/Telefon/Buchung/Preis/Lage (`e.priv`) und aus Blogs gezogene Bilder (`photos/`) sind dort normaler Klartext.
- „Veröffentlichen“ (Browser, Schlüssel = Passwort, der Server kennt es nie): verschlüsselt alles mit AES-GCM (PBKDF2 250k) nach `pub/`: `meta.json` (Salt + Prüfwert), `data.enc` (data.json ohne pin + Tabelle Pfad→Dateiname), `f/<24 Hex>.bin` (GPX, Fotos; Name = SHA-256(Salt+Inhalt), bereits vorhandene werden übersprungen, verwaiste gelöscht via `/api/pubfinish`). Danach git add/commit/push. API: `/api/publist`, `/api/pub?name=`, `/api/pubfinish`.
- Passwort: mindestens 10 Zeichen beim Festlegen (🔑-Knopf im Planer oder beim ersten Veröffentlichen). Neues Passwort = neuer Salt = alles wird neu verschlüsselt. Vergessen = nicht rettbar (lesbare `data/` bleibt am PC).
- Gast-Ansicht (Handy/GitHub Pages, auch `?viewer`): Sperrbildschirm, Passwort einmal je Gerät (Schlüssel nicht auslesbar in IndexedDB), lädt `pub/data.enc`, entschlüsselt Dateien erst bei Bedarf (`ensureFiles`, Blob-URLs). Offline-Speicher cached die verschlüsselten Dateien. 🔒 = sperren.
- Backup: GitHub hält nur noch die verschlüsselte Fassung. Die lesbare Sicherung ist der Ordner `data/` am PC (bitte selbst sichern, z. B. OneDrive/USB).
- Git-Verlauf wurde am 22.12.2026 neu begonnen (Orphan-Commit, Force-Push), damit die früher unverschlüsselt veröffentlichten Daten nicht mehr im Branch stehen.

## NEUE ARCHITEKTUR (22.12.2026) – ersetzt Planer-Server, Veröffentlichen-Knopf und data/
Alfi will die installierte PWA selbst zum Planen nutzen; der lokale Python-Planer (server.py, start-aoTRIP.bat, Desktop-Verknüpfung) ist gelöscht. Frühere Abschnitte zu Planer-Server/Veröffentlichen/priv-PIN sind überholt.
- Speicher: nur das Repo walterhansi/aoTRIP, Ordner `pub/` (verschlüsselt: `meta.json`, `data.enc`, `f/<24hex>.bin`). Die App liest/schreibt per GitHub-API (Git-Data-API: Blobs, Tree, Commit, Ref-Update ohne Force) – siehe `doSync()` in app.js. Jede Speicherung = ein Commit „aoTRIP: Daten“, Pages aktualisiert nach 1–2 Min für Gäste.
- Bearbeiten ist freigeschaltet, wenn auf dem Gerät ein GitHub-Token liegt (fine-grained, nur Repo aoTRIP, Contents Read/Write). Token liegt mit dem Passwort-Schlüssel verschlüsselt in IndexedDB (`kv/token`). Ohne Token: nur Lesen (`state.editor=false`). `?viewer` erzwingt Lesen.
- Mit Token liest die App Daten direkt über die API (frisch, kein Pages-Verzug), sonst über `pub/…` (Service Worker network-first). Konflikt (anderes Gerät hat gespeichert) → Fehlermeldung, Seite neu laden.
- Neue Dateien (GPX, Fotos) bleiben bis zum Speichern in `state.pending` (Blob-URLs), Namen = SHA-256(Salt+Inhalt). Orphans werden beim Speichern aus dem Tree gelöscht.
- Erster Start (kein `pub/meta.json`): `setupScreen()` fragt Token + neues Passwort (≥10 Zeichen). Einstellungen (⚙): Token setzen/entfernen, Passwort ändern (verschlüsselt alle Dateien neu), Import aus altem Planer (Ordner `data`; alte PIN-private Daten gehen verloren), Sperren.
- Bilder per URL ziehen: Browser darf nur laden, wenn die Quelle CORS erlaubt; sonst Hinweis (Bild speichern und als Datei ziehen). Keine Server-Hilfe mehr.
- Programm-Updates (durch Claude): `python tools/stamp.py`, dann git commit + push. Die App meldet „Jetzt aktualisieren“.
- Testen: Mock-GitHub-Server im Scratchpad (`mockgh.py`, localStorage `ar-api` = lokale Mock-Adresse, Test-Token `test-token`), nie echtes Token verwenden.

## FAHRTEN / HISTORIE (23.12.2026)
- Datenmodell: `e.rides = [{id, date, rating, note}]`; gefahrene Tracks sind normale `e.tracks`-Einträge mit `kind:'gefahren'` und `ride:<rideId>`. Das alte `e.done` entfällt; `migrateRides(e)` wandelt es beim Laden (und im Editor) in eine erste Fahrt um und hängt vorhandene gefahrene Tracks daran.
- Detail: Block „Fahrten“ (`ridesBlock`) direkt unter den Kennzahlen, neueste zuerst, Knopf „✓ Gefahren“ (nur mit Token) öffnet `rideDialog` (Datum heute, Bewertung, Kommentar, mehrere GPX; Datum wird aus dem ersten `<time>` der GPX vorgeschlagen, solange man es nicht selbst ändert). „Ändern“ im selben Dialog (inkl. Track nachtragen/entfernen, Fahrt löschen). „Auf Karte“ klickt den passenden Track-Tab.
- Im Bearbeiten-Formular gibt es „Nachher“ und die Auswahl „Tatsächlich gefahren“ nicht mehr; GPX dort sind immer geplante Strecken.
- Status wird NOCH NICHT automatisch gepflegt (Schritt 2: Rhythmus/fällig, Status-Automatik) und es gibt noch keine Erinnerung „Track fehlt“ (Schritt 3).

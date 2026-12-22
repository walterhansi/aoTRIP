#!/usr/bin/env python3
"""aoTRIP – lokaler Planer-Server.

Liefert die Seite aus und nimmt Änderungen am Datenordner entgegen.
Läuft nur auf diesem PC (127.0.0.1). Auf GitHub Pages gibt es ihn nicht,
dort ist die Seite nur eine Ansicht.
"""
import http.server
import datetime
import hashlib
import ipaddress
import json
import os
import re
import socket
import socketserver
import subprocess
import sys
import threading
import urllib.error
import urllib.request
import webbrowser
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
PORT = 8780
for _i, _a in enumerate(sys.argv):
    if _a == "--port" and _i + 1 < len(sys.argv):
        PORT = int(sys.argv[_i + 1])
ALLOWED_HOSTS = {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}
PUB = os.path.join(ROOT, "pub")
PUB_RE = re.compile(r"^(data\.enc|meta\.json|f/[0-9a-f]{24}\.bin)$")
FILE_RE = re.compile(r"^(photos|gpx|priv)/[A-Za-z0-9._-]{1,120}$")
MAX_UPLOAD = 40 * 1024 * 1024


def clean_orphans(text):
    """Löscht Fotos und GPX-Dateien, die in data.json nicht mehr vorkommen."""
    removed = []
    for sub in ("photos", "gpx", "priv"):
        folder = os.path.join(DATA, sub)
        if not os.path.isdir(folder):
            continue
        for name in os.listdir(folder):
            if name not in text:
                try:
                    os.remove(os.path.join(folder, name))
                    removed.append(f"{sub}/{name}")
                except OSError:
                    pass
    return removed


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **kw):
        return None


def _public_host(host):
    """Nur Adressen im öffentlichen Internet zulassen (nie den eigenen PC oder das Heimnetz)."""
    for info in socket.getaddrinfo(host, None):
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


def fetch_image(url):
    """Lädt ein Bild von einer Webseite (für Drag und Drop aus Reiseberichten)."""
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(4):
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise ValueError("Nur http- und https-Adressen")
        if not _public_host(u.hostname):
            raise ValueError("Adresse nicht erlaubt")
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 aoTRIP", "Accept": "image/*,*/*;q=0.5"})
        try:
            r = opener.open(req, timeout=15)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308) and e.headers.get("Location"):
                url = urllib.request.urljoin(url, e.headers["Location"])
                continue
            raise
        with r:
            ctype = r.headers.get("Content-Type", "")
            if not ctype.startswith("image/"):
                raise ValueError("Das ist kein Bild")
            data = r.read(MAX_UPLOAD + 1)
            if len(data) > MAX_UPLOAD:
                raise ValueError("Bild zu groß")
            return data, ctype
    raise ValueError("Zu viele Weiterleitungen")


CODE_FILES = ["index.html", "app.js", "gpx.js", "crypto.js", "style.css", "manifest.webmanifest"]
CODE_DIRS = ["leaflet", "icons", "fonts"]
VERSION_RE = re.compile(r"^const VERSION = '[^']*'; // @@VERSION@@$", re.M)


def code_hash():
    """Prüfsumme über alle Programmdateien (nicht über die Inhalte in data/)."""
    h = hashlib.sha1()
    paths = [os.path.join(ROOT, f) for f in CODE_FILES]
    for d in CODE_DIRS:
        for base, _, files in os.walk(os.path.join(ROOT, d)):
            paths += [os.path.join(base, f) for f in files]
    sw_path = os.path.join(ROOT, "sw.js")
    for p in sorted(paths):
        h.update(os.path.relpath(p, ROOT).replace("\\", "/").encode())
        with open(p, "rb") as f:
            h.update(f.read())
    with open(sw_path, encoding="utf-8") as f:
        h.update(VERSION_RE.sub("", f.read()).encode())  # sw.js ohne die Versionszeile
    return h.hexdigest()[:8]


def stamp_version():
    """Trägt eine neue Versionsnummer ein, aber nur wenn sich das Programm geändert hat.
    Dann bemerkt das Handy ein Update. Reine Inhaltsänderungen brauchen kein Programm-Update."""
    sw_path = os.path.join(ROOT, "sw.js")
    ver_path = os.path.join(ROOT, "version.json")
    new = code_hash()
    old = None
    try:
        with open(ver_path, encoding="utf-8") as f:
            old = json.load(f).get("version")
    except (OSError, ValueError):
        pass
    if old == new:
        return new, False
    built = datetime.datetime.now().strftime("%d.%m.%Y %H:%M")
    with open(sw_path, encoding="utf-8") as f:
        text = f.read()
    text = VERSION_RE.sub(f"const VERSION = '{new}'; // @@VERSION@@", text)
    with open(sw_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    with open(ver_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump({"version": new, "built": built}, f)
    return new, True


def git(*args):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    return r.returncode, (r.stdout + r.stderr).strip()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _host_ok(self):
        return self.headers.get("Host", "") in ALLOWED_HOSTS

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length", "0"))
        if n > MAX_UPLOAD:
            raise ValueError("zu groß")
        return self.rfile.read(n)

    def _write_ok(self):
        # nur Aufrufe von unserer eigenen Seite zulassen
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc not in ALLOWED_HOSTS:
            return False
        return self._host_ok()

    def do_GET(self):
        if not self._host_ok():
            self.send_error(403)
            return
        path = urlparse(self.path).path
        if path == "/api/ping":
            self._json({"ok": True, "editor": True})
            return
        if path == "/api/publist":
            folder = os.path.join(PUB, "f")
            names = [n[:-4] for n in os.listdir(folder) if n.endswith(".bin")] if os.path.isdir(folder) else []
            self._json({"ok": True, "names": names})
            return
        if path.startswith("/server.py") or path.startswith("/.git"):
            self.send_error(404)
            return
        super().do_GET()

    def do_PUT(self):
        if not self._write_ok():
            self.send_error(403)
            return
        path = urlparse(self.path).path
        if path != "/api/data":
            self.send_error(404)
            return
        try:
            raw = self._body()
            obj = json.loads(raw.decode("utf-8"))
            text = json.dumps(obj, ensure_ascii=False, indent=1)
            os.makedirs(DATA, exist_ok=True)
            tmp = os.path.join(DATA, "data.json.tmp")
            with open(tmp, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            os.replace(tmp, os.path.join(DATA, "data.json"))
            self._json({"ok": True})
        except Exception as e:  # noqa: BLE001
            self._json({"ok": False, "error": str(e)}, 400)

    def do_POST(self):
        if not self._write_ok():
            self.send_error(403)
            return
        u = urlparse(self.path)
        if u.path == "/api/upload":
            rel = parse_qs(u.query).get("path", [""])[0]
            if not FILE_RE.match(rel):
                self._json({"ok": False, "error": "Pfad nicht erlaubt"}, 400)
                return
            try:
                raw = self._body()
                dest = os.path.join(DATA, *rel.split("/"))
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "wb") as f:
                    f.write(raw)
                self._json({"ok": True, "bytes": len(raw)})
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if u.path == "/api/pub":
            name = parse_qs(u.query).get("name", [""])[0]
            if not PUB_RE.match(name):
                self._json({"ok": False, "error": "Name nicht erlaubt"}, 400)
                return
            try:
                raw = self._body()
                dest = os.path.join(PUB, *name.split("/"))
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                tmp = dest + ".tmp"
                with open(tmp, "wb") as f:
                    f.write(raw)
                os.replace(tmp, dest)
                self._json({"ok": True, "bytes": len(raw)})
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if u.path == "/api/pubfinish":
            try:
                keep = set(json.loads(self._body().decode("utf-8")).get("keep", []))
                folder = os.path.join(PUB, "f")
                removed = 0
                if os.path.isdir(folder):
                    for n in os.listdir(folder):
                        if n.endswith(".bin") and n[:-4] not in keep:
                            os.remove(os.path.join(folder, n))
                            removed += 1
                self._json({"ok": True, "removed": removed})
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if u.path == "/api/publish":
            self._publish()
            return
        if u.path == "/api/fetch":
            url = parse_qs(u.query).get("url", [""])[0]
            try:
                data, ctype = fetch_image(url)
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "error": str(e)}, 400)
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_error(404)

    def _publish(self):
        if not os.path.isdir(os.path.join(ROOT, ".git")):
            self._json({"ok": False, "error": "Kein Git-Ordner. Veröffentlichen ist noch nicht eingerichtet."})
            return
        code, out = git("remote")
        if not out.strip():
            self._json({"ok": False, "error": "Noch kein GitHub-Ziel eingerichtet (git remote fehlt)."})
            return
        # verwaiste Fotos/GPX (nicht mehr in data.json) vor dem Veröffentlichen entfernen
        try:
            with open(os.path.join(DATA, "data.json"), encoding="utf-8") as f:
                clean_orphans(f.read())
        except OSError:
            pass
        try:
            ver, changed = stamp_version()
        except OSError as e:
            self._json({"ok": False, "error": f"Version konnte nicht gesetzt werden: {e}"})
            return
        git("add", "-A")
        code, out = git("status", "--porcelain")
        log = []
        if out.strip():
            code, o = git("commit", "-m", "aoTRIP: Daten aktualisiert")
            log.append(o)
            if code != 0:
                self._json({"ok": False, "error": o})
                return
        else:
            log.append("Keine Änderungen seit der letzten Veröffentlichung.")
        code, o = git("push")
        log.append(o)
        if code != 0:
            code, o = git("push", "-u", "origin", "HEAD")
            log.append(o)
        self._json({"ok": code == 0, "version": ver, "programm_neu": changed, "log": "\n".join(l for l in log if l)})


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    no_browser = "--no-browser" in sys.argv
    try:
        srv = Server(("127.0.0.1", PORT), Handler)
    except OSError:
        # läuft schon: nur Browser öffnen
        if not no_browser:
            webbrowser.open(f"http://localhost:{PORT}/")
        print("aoTRIP läuft schon.")
        return
    print(f"aoTRIP-Planer läuft auf http://localhost:{PORT}/  (Fenster offen lassen, zum Beenden schließen)")
    if not no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(f"http://localhost:{PORT}/")).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

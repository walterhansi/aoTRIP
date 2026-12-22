#!/usr/bin/env python3
"""Setzt vor dem Hochladen einer Programmänderung die Versionsnummer (sw.js, version.json).
Nur für Claude/Entwicklung. Alfi braucht das nicht: Inhalte speichert die App selbst."""
import datetime
import hashlib
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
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



if __name__ == "__main__":
    print(stamp_version())

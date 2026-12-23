import { parseGpx, estimateHours, fmtHours } from './gpx.js';
import * as C from './crypto.js';

const L = window.L;
const TYPES = {
  rennrad: { label: 'Rennrad', color: '#2b6a9a' },
  tourenrad: { label: 'Tourenrad', color: '#b5653a' },
  wandern: { label: 'Wandern', color: '#3f7d4a' },
  bergtour: { label: 'Bergtour', color: '#7a5a9c' },
  city: { label: 'City', color: '#c0507a' },
  reiseziel: { label: 'Reiseziel', color: '#a8841f' },
};
const STATUS = { idee: 'Idee', geplant: 'Geplant', gebucht: 'Gebucht', erledigt: 'Erledigt' };
const STATUS_ORDER = ['gebucht', 'geplant', 'idee', 'erledigt'];
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const DEFAULT_HOME = { name: 'Moosburg', lat: 48.4717, lon: 11.9367 };

const state = {
  data: null,
  editor: false,
  key: null,
  enc: true,         // alle Inhalte liegen verschlüsselt auf GitHub (pub/)
  token: null,       // GitHub-Token: nur damit ist Bearbeiten freigeschaltet
  head: null, dataSha: null, pending: {}, dirty: false, metaDirty: false,
  files: {},         // Pfad -> Name der verschlüsselten Datei
  blobs: {},         // Pfad -> entschlüsselte Blob-Adresse
  filter: { q: '', types: new Set(), status: new Set() },
  maps: [],
};

// ------------------------------------------------------------------ Helfer
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') { if (v) el[k] = true; }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  kids.forEach((k) => el.append(k));
  return el;
}
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const num = (n, d = 0) => (n == null ? '–' : n.toLocaleString('de-DE', { maximumFractionDigits: d, minimumFractionDigits: d }));
const fmtDrive = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min` : `${min} min`);
const fmtDate = (s) => (s ? new Date(s + 'T12:00:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const rid = () => Math.random().toString(36).slice(2, 8);
const dataUrl = (rel) => (state.enc ? (state.blobs[rel] || '') : 'data/' + rel);
function filesOf(e) {
  return [...(e.photos || []).map((p) => p.file), e.stay && e.stay.photo, ...(e.tracks || []).map((t) => t.file), ...(e.fields || []).map((f) => f.file)].filter(Boolean);
}
const MIME = { gpx: 'application/gpx+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
// Gast-Ansicht: Dateien holen und entschlüsseln (Fotos, GPX). Im Planer liegen sie lesbar vor.
async function ensureFiles(rels) {
  if (!state.enc || !state.key) return;
  await Promise.all([...new Set(rels)].map(async (rel) => {
    if (state.blobs[rel] || !state.files[rel]) return;
    try {
      let r = await fetch(`pub/f/${state.files[rel]}.bin`);
      if (!r.ok && state.token && state.head) r = await ghRaw(`pub/f/${state.files[rel]}.bin`, state.head);   // frisch gespeichert, Seite noch nicht aktualisiert
      if (!r.ok) return;
      const buf = await C.decryptBytes(state.key, await r.arrayBuffer());
      state.blobs[rel] = URL.createObjectURL(new Blob([buf], { type: MIME[rel.split('.').pop().toLowerCase()] || 'application/octet-stream' }));
    } catch { /* Datei fehlt oder defekt */ }
  }));
}

function destroyMaps() {
  state.maps.forEach((m) => { try { m.remove(); } catch { /* weg */ } });
  state.maps = [];
}

function makeMap(el, { offlineNote = true } = {}) {
  const map = L.map(el, { zoomControl: true, attributionControl: true, tap: false });
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
  const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenTopoMap, © OpenStreetMap' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri World Imagery' });
  const layers = { Karte: osm, Topo: topo, Satellit: sat };
  const saved = localStorage.getItem('ar-layer');
  (layers[saved] || osm).addTo(map);
  L.control.layers(layers, null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', (e) => localStorage.setItem('ar-layer', e.name));
  map.setView([48.4, 11.9], 7);
  if (offlineNote && !navigator.onLine) {
    el.parentElement.append(h('div', { class: 'offline-note' }, 'Karte braucht Netz, Strecke wird trotzdem gezeichnet'));
  }
  state.maps.push(map);
  setTimeout(() => map.invalidateSize(), 50);
  return map;
}

// ------------------------------------------------------------------ GitHub-Speicher
// Alles liegt verschlüsselt im Repo (pub/). Die App liest und schreibt es selbst über die GitHub-Schnittstelle.
const REPO = 'walterhansi/aoTRIP', BRANCH = 'main';
const apiBase = () => localStorage.getItem('ar-api') || 'https://api.github.com';
async function gh(path, opts = {}, token = state.token) {
  const r = await fetch(apiBase() + path, { cache: 'no-store', ...opts, headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', ...(opts.headers || {}) } });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const err = new Error(j.message || 'GitHub ' + r.status); err.status = r.status; throw err;
  }
  return r.status === 204 ? null : r.json();
}
const ghRaw = (path, ref) => fetch(`${apiBase()}/repos/${REPO}/contents/${path}?ref=${ref}`, { cache: 'no-store', headers: { Authorization: 'Bearer ' + state.token, Accept: 'application/vnd.github.raw+json' } });
const bytes64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function getHead() { return (await gh(`/repos/${REPO}/git/ref/heads/${BRANCH}`)).object.sha; }
async function getTree(head) {
  const c = await gh(`/repos/${REPO}/git/commits/${head}`);
  const t = await gh(`/repos/${REPO}/git/trees/${c.tree.sha}?recursive=1`);
  return { treeSha: c.tree.sha, entries: new Map(t.tree.filter((x) => x.type === 'blob').map((x) => [x.path, x.sha])) };
}
async function verifyToken(token) {
  try { const j = await gh(`/repos/${REPO}`, {}, token); return !!(j.permissions && j.permissions.push); } catch { return false; }
}
async function loadToken() {
  const blob = await C.kvGet('token');
  if (!blob || !state.key) return null;
  try { return (await C.decryptJson(state.key, blob)).token || null; } catch { return null; }
}
async function storeToken(token) { await C.kvPut('token', await C.encryptJson(state.key, { token })); state.token = token; }

// Neue oder geänderte Datei vormerken; sie wird beim nächsten Speichern verschlüsselt hochgeladen
async function upload(rel, blob) {
  state.pending[rel] = blob;
  state.blobs[rel] = URL.createObjectURL(blob);
}

let chain = Promise.resolve();
function saveData() {
  if (!state.token) return Promise.reject(new Error('Bearbeiten ist nicht freigeschaltet.'));
  state.dirty = true;
  const p = chain.then(doSync);
  chain = p.catch(() => {});
  return p;
}
async function doSync() {
  if (!state.dirty) return;
  const saltBytes = C.unb64(state.data.pin.salt);
  const head = await getHead();
  const { treeSha, entries } = await getTree(head);
  if (head !== state.head) {
    // Es wurde etwas committet (z. B. Programm-Update). Nur ein Konflikt, wenn die Daten selbst anders sind.
    if (state.dataSha && entries.get('pub/data.enc') !== state.dataSha) {
      throw new Error('Auf einem anderen Gerät wurde inzwischen gespeichert. Bitte die Seite neu laden. Deine letzte Änderung geht dabei verloren.');
    }
    state.head = head;
  }
  const mk = async (bytes) => (await gh(`/repos/${REPO}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: bytes64(bytes), encoding: 'base64' }) })).sha;
  const changes = [];
  const files = {}, keep = new Set();
  const rels = [...new Set(state.data.entries.flatMap(filesOf))];
  let n = 0;
  for (const rel of rels) {
    if (state.pending[rel]) {
      toast(`Speichere … Datei ${++n}`, 60000);
      const bytes = new Uint8Array(await state.pending[rel].arrayBuffer());
      const salted = new Uint8Array(saltBytes.length + bytes.length);
      salted.set(saltBytes, 0); salted.set(bytes, saltBytes.length);
      const name = hex(await crypto.subtle.digest('SHA-256', salted)).slice(0, 24);
      files[rel] = name; keep.add(name);
      if (!entries.has(`pub/f/${name}.bin`)) changes.push({ path: `pub/f/${name}.bin`, mode: '100644', type: 'blob', sha: await mk(await C.encryptBytes(state.key, bytes)) });
    } else if (state.files[rel]) { files[rel] = state.files[rel]; keep.add(state.files[rel]); }
  }
  for (const path of entries.keys()) {
    const m = path.match(/^pub\/f\/([0-9a-f]{24})\.bin$/);
    if (m && !keep.has(m[1])) changes.push({ path, mode: '100644', type: 'blob', sha: null });
  }
  const dataCopy = JSON.parse(JSON.stringify(state.data));
  delete dataCopy.pin;
  const pack = new TextEncoder().encode(JSON.stringify({ data: dataCopy, files }));
  const dataSha = await mk(await C.encryptBytes(state.key, pack));
  changes.push({ path: 'pub/data.enc', mode: '100644', type: 'blob', sha: dataSha });
  if (state.metaDirty || !entries.has('pub/meta.json')) changes.push({ path: 'pub/meta.json', mode: '100644', type: 'blob', sha: await mk(new TextEncoder().encode(JSON.stringify({ v: 1, pin: state.data.pin }))) });
  const tree = await gh(`/repos/${REPO}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: treeSha, tree: changes }) });
  const commit = await gh(`/repos/${REPO}/git/commits`, { method: 'POST', body: JSON.stringify({ message: 'aoTRIP: Daten', tree: tree.sha, parents: [head] }) });
  try { await gh(`/repos/${REPO}/git/refs/heads/${BRANCH}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) }); }
  catch (err) { if (err.status === 422) throw new Error('Auf einem anderen Gerät wurde inzwischen gespeichert. Bitte die Seite neu laden.'); throw err; }
  state.head = commit.sha; state.dataSha = dataSha; state.files = files; state.pending = {};
  state.dirty = false; state.metaDirty = false;
  toast('Gespeichert', 1200);
}

// Gast- und Planer-Ansicht laden: Meta, Passwort, Token, Daten
async function loadPublished() {
  state.data = { version: 1, home: DEFAULT_HOME, pin: null, entries: [] };
  const viewerOnly = new URLSearchParams(location.search).has('viewer');
  let meta = null;
  try { const r = await fetch('pub/meta.json', { cache: 'no-store' }); if (r.ok) meta = await r.json(); } catch { /* offline und nie geladen */ }
  if (!meta) { await setupScreen(); return; }
  state.data.pin = meta.pin;
  await loadStoredKey();
  if (!state.key) await unlockScreen();
  state.token = viewerOnly ? null : await loadToken();
  let packBuf = null;
  if (state.token) {
    try {
      state.head = await getHead();
      const { entries } = await getTree(state.head);
      state.dataSha = entries.get('pub/data.enc') || null;
      const r = await ghRaw('pub/data.enc', state.head);
      if (r.ok) packBuf = await r.arrayBuffer();
      const rm = await ghRaw('pub/meta.json', state.head);
      if (rm.ok) { const m2 = await rm.json(); state.data.pin = m2.pin; if (m2.pin.salt !== meta.pin.salt) { await C.clearKey(); location.reload(); return; } }
    } catch { state.token = null; toast('Keine Verbindung zu GitHub: nur Lesen.', 4000); }
  }
  if (!packBuf) {
    try {
      const r = await fetch('pub/data.enc', { cache: 'no-store' });
      if (r.ok) packBuf = await r.arrayBuffer();
    } catch { /* offline */ }
  }
  state.editor = !!state.token;
  if (!packBuf) return;                           // noch keine Daten
  try {
    const pack = JSON.parse(new TextDecoder().decode(await C.decryptBytes(state.key, packBuf)));
    const pin = state.data.pin;
    state.data = pack.data; state.data.pin = pin; state.files = pack.files || {};
    state.data.home = state.data.home || DEFAULT_HOME;
    state.data.entries = state.data.entries || [];
    state.data.entries.forEach(migrateRides);
  } catch {
    await C.clearKey(); state.key = null; location.reload();
  }
}

// Erster Start: Token und Passwort festlegen, leeres Archiv anlegen
function setupScreen() {
  return new Promise((resolve) => {
    $('#editor-actions').hidden = true; $('#btn-lock').hidden = true;
    const tok = h('input', { type: 'password', autocomplete: 'off', placeholder: 'GitHub-Token (github_pat_…)', 'aria-label': 'GitHub-Token' });
    const pw = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Neues Passwort (mind. 10 Zeichen)', 'aria-label': 'Passwort' });
    const pw2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Passwort wiederholen', 'aria-label': 'Passwort wiederholen' });
    const msg = h('div', { class: 'small', style: { color: '#b3261e', minHeight: '1.3rem' } });
    const ok = h('button', { class: 'btn primary', type: 'button' }, 'Einrichten');
    ok.onclick = async () => {
      if (pw.value.length < 10) { msg.textContent = 'Das Passwort braucht mindestens 10 Zeichen.'; return; }
      if (pw.value !== pw2.value) { msg.textContent = 'Die Passwörter sind verschieden.'; return; }
      ok.disabled = true; msg.textContent = 'Prüfe …';
      try {
        if (!(await verifyToken(tok.value.trim()))) throw new Error('Das Token ist ungültig oder darf nicht schreiben (Contents: Read and write für aoTRIP).');
        const salt = C.newSalt();
        const key = await C.deriveKey(pw.value, salt);
        state.data.pin = { salt, check: await C.encryptJson(key, { ok: 'aoreisen' }) };
        await C.saveKey(key, salt);
        state.key = key;
        await storeToken(tok.value.trim());
        state.head = await getHead();
        state.metaDirty = true; state.editor = true;
        await saveData();
        $('#btn-lock').hidden = false;
        resolve();
      } catch (e) { msg.textContent = String(e.message || e); ok.disabled = false; }
    };
    $('#view').replaceChildren(h('div', { class: 'lockscreen' },
      h('h1', {}, h('span', { class: 'brand-ao' }, 'ao'), 'TRIP'),
      h('p', { class: 'muted' }, 'Erster Start. Hier ist noch nichts gespeichert. Lege ein Passwort fest und gib das GitHub-Token ein, mit dem diese App speichern darf.'),
      tok, pw, pw2, msg, ok));
  });
}

function unlockScreen() {
  return new Promise((resolve) => {
    $('#editor-actions').hidden = true; $('#btn-lock').hidden = true;
    const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Passwort', placeholder: 'Passwort' });
    const msg = h('div', { class: 'small', style: { color: '#b3261e', minHeight: '1.3rem' } });
    const ok = h('button', { class: 'btn primary', type: 'button' }, 'Öffnen');
    const go = async () => {
      if (!pw.value) return;
      ok.disabled = true; msg.textContent = 'Prüfe …';
      try {
        const key = await C.deriveKey(pw.value, state.data.pin.salt);
        const v = await C.decryptJson(key, state.data.pin.check).catch(() => null);
        if (!v || v.ok !== 'aoreisen') { msg.textContent = 'Passwort stimmt nicht.'; ok.disabled = false; pw.select(); return; }
        await C.saveKey(key, state.data.pin.salt);
        state.key = key; $('#btn-lock').hidden = false;
        resolve();
      } catch (e) { msg.textContent = String(e.message || e); ok.disabled = false; }
    };
    ok.onclick = go;
    pw.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') go(); });
    $('#view').replaceChildren(h('div', { class: 'lockscreen' },
      h('h1', {}, h('span', { class: 'brand-ao' }, 'ao'), 'TRIP'),
      h('p', { class: 'muted' }, 'Bitte Passwort eingeben. Das ist auf diesem Gerät nur einmal nötig.'),
      pw, msg, ok));
    setTimeout(() => pw.focus(), 50);
  });
}

// ------------------------------------------------------------------ PIN
async function loadStoredKey() {
  const s = await C.loadKey();
  if (!s || !state.data.pin || s.salt !== state.data.pin.salt) return;
  try {
    const v = await C.decryptJson(s.key, state.data.pin.check);
    if (v && v.ok === 'aoreisen') state.key = s.key;
  } catch { await C.clearKey(); }
}

function modal(content) {
  const ov = $('#overlay');
  ov.replaceChildren(h('div', { class: 'modal', onclick: (e) => e.stopPropagation() }, content));
  ov.hidden = false;
  ov.onclick = closeModal;
  return ov;
}
function closeModal() { const ov = $('#overlay'); ov.hidden = true; ov.replaceChildren(); ov.onclick = null; }

function askPin({ setup = false } = {}) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Passwort' });
    const inp2 = setup ? h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Passwort wiederholen', placeholder: 'wiederholen' }) : null;
    const msg = h('div', { class: 'small', style: { color: '#b3261e', minHeight: '1.2rem' } });
    const ok = h('button', { class: 'btn primary', type: 'button' }, 'OK');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Abbrechen');
    const done = (v) => { closeModal(); resolve(v); };
    const go = async () => {
      const pin = inp.value.trim();
      if (setup && pin.length < 10) { msg.textContent = 'Mindestens 10 Zeichen, z. B. vier zufällige Wörter.'; return; }
      if (!pin) return;
      ok.disabled = true; msg.textContent = '';
      try {
        if (setup) {
          if (inp2.value.trim() !== pin) { msg.textContent = 'Die beiden Passwörter sind verschieden.'; ok.disabled = false; return; }
          const salt = C.newSalt();
          const key = await C.deriveKey(pin, salt);
          state.data.pin = { salt, check: await C.encryptJson(key, { ok: 'aoreisen' }) };
          await C.saveKey(key, salt);
          state.key = key; state.metaDirty = true;
          if (state.token) await storeToken(state.token);
          done(true);
        } else {
          const key = await C.deriveKey(pin, state.data.pin.salt);
          try { const v = await C.decryptJson(key, state.data.pin.check); if (v.ok !== 'aoreisen') throw 0; }
          catch { msg.textContent = 'Passwort stimmt nicht.'; ok.disabled = false; inp.select(); return; }
          await C.saveKey(key, state.data.pin.salt);
          state.key = key;
          done(true);
        }
      } catch (e) { msg.textContent = String(e.message || e); ok.disabled = false; }
    };
    ok.onclick = go; cancel.onclick = () => done(false);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') (inp2 || { focus: go }).focus(); });
    if (inp2) inp2.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    if (!setup) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    modal([
      h('h2', {}, setup ? 'Passwort festlegen' : 'Passwort eingeben'),
      h('p', { class: 'muted small' }, setup
        ? 'Verschlüsselt alles (Touren, Notizen, Strecken, Fotos). Weil die Dateien öffentlich im Netz liegen, muss das Passwort lang sein: mindestens 10 Zeichen, am besten vier zufällige Wörter. Es lässt sich nicht zurücksetzen, bitte sicher notieren.'
        : 'Passwort eingeben.'),
      inp, inp2, msg,
      h('div', { class: 'row' }, cancel, ok),
    ]);
    setTimeout(() => inp.focus(), 50);
  });
}

async function toggleLock() { openSettings(); }

function openSettings() {
  const body = [h('h2', {}, 'aoTRIP')];
  const close = h('button', { class: 'btn', type: 'button', onclick: closeModal }, 'Schließen');
  body.push(h('p', { class: 'small muted' }, state.editor ? 'Bearbeiten ist auf diesem Gerät freigeschaltet.' : 'Dieses Gerät kann nur lesen.'));
  if (!state.editor) {
    const tok = h('input', { type: 'password', autocomplete: 'off', placeholder: 'GitHub-Token (github_pat_…)' });
    const msg = h('div', { class: 'small', style: { color: '#b3261e', minHeight: '1.2rem' } });
    const go = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      msg.textContent = 'Prüfe …';
      if (!(await verifyToken(tok.value.trim()))) { msg.textContent = 'Token ungültig oder ohne Schreibrecht (Contents: Read and write).'; return; }
      await storeToken(tok.value.trim()); location.reload();
    } }, 'Bearbeiten freischalten');
    body.push(h('p', { class: 'small' }, 'Zum Planen braucht dieses Gerät einmal ein GitHub-Token: github.com → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate. Nur das Repository aoTRIP wählen, Berechtigung „Contents: Read and write“.'), tok, msg, go);
  } else {
    body.push(
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: changePassword }, 'Passwort ändern'),
        h('button', { class: 'btn', type: 'button', onclick: async () => { if (!confirm('Token von diesem Gerät entfernen? Danach kann es nur noch lesen.')) return; await C.kvDel('token'); location.reload(); } }, 'Token entfernen')));
  }
  body.push(h('div', { class: 'row', style: { marginTop: '.8rem' } },
    h('button', { class: 'btn', type: 'button', onclick: async () => { await C.clearKey(); state.key = null; location.reload(); } }, '🔒 Sperren'), close));
  modal(body);
}

async function changePassword() {
  if (state.dirty) { toast('Erst speichern, dann das Passwort ändern.'); return; }
  closeModal();
  try {
    toast('Entschlüssele Dateien …', 60000);
    const rels = [...new Set(state.data.entries.flatMap(filesOf))];
    await ensureFiles(rels);
    for (const rel of rels) { if (state.blobs[rel]) state.pending[rel] = await (await fetch(state.blobs[rel])).blob(); }
    const oldFiles = state.files; state.files = {};
    if (!(await askPin({ setup: true }))) { state.files = oldFiles; state.pending = {}; return; }
    await saveData();
    toast('Passwort geändert. Andere Geräte fragen neu.', 5000);
  } catch (e) { toast('Fehler: ' + e.message, 5000); }
}

// ------------------------------------------------------------------ Kopfzeile / Theme
function refreshHeader() {
  $('#btn-lock').textContent = '⚙';
  $('#btn-lock').title = 'Einstellungen';
  const t = localStorage.getItem('ar-theme') || 'auto';
  $('#btn-theme').textContent = { auto: '◐', light: '☀', dark: '☾' }[t];
  document.documentElement.dataset.theme = t === 'auto' ? '' : t;
  if (t === 'auto') delete document.documentElement.dataset.theme;
  $('#editor-actions').hidden = !state.editor;
}

function cycleTheme() {
  const order = ['auto', 'light', 'dark'];
  const cur = localStorage.getItem('ar-theme') || 'auto';
  localStorage.setItem('ar-theme', order[(order.indexOf(cur) + 1) % 3]);
  refreshHeader();
  toast({ auto: 'Darstellung: automatisch', light: 'Darstellung: hell', dark: 'Darstellung: dunkel' }[localStorage.getItem('ar-theme')]);
}

// ------------------------------------------------------------------ Eintrags-Auswertung
const byId = (id) => state.data.entries.find((e) => e.id === id);
function primaryTrack(e) { return (e.tracks || []).find((t) => t.kind !== 'gefahren') || (e.tracks || [])[0] || null; }
function placePoint(e) { return e.place && e.place.lat != null ? [e.place.lat, e.place.lon] : null; }
function startPoint(e) {
  if (e.type === 'reiseziel') return placePoint(e);
  const t = primaryTrack(e);
  return (t && t.coords && t.coords[0]) || placePoint(e);
}
// Tourenvorrat eines Reiseziels: eigene GPX plus verknüpfte Tagestouren (Verweise, keine Kopien)
function vorratOf(e) {
  const out = (e.tracks || []).map((t) => ({ t, type: t.type || 'wandern', label: t.name || 'Tour', entry: null, ownEntry: e }));
  for (const id of e.linkedTours || []) {
    const le = byId(id);
    if (!le || le.type === 'reiseziel') continue;
    const plans = (le.tracks || []).filter((t) => t.kind !== 'gefahren');
    plans.forEach((t) => out.push({ t, type: le.type, label: plans.length > 1 ? `${le.title} – ${t.name || 'Strecke'}` : le.title, entry: le, ownEntry: le }));
  }
  for (const l of e.tourLinks || []) out.push({ t: null, link: l, type: l.type || 'wandern', label: l.name || hostOf(l.url) });
  return out;
}
function entryStats(e) {
  if (e.type === 'reiseziel') return null;
  const t = primaryTrack(e);
  if (!t) return null;
  return { km: t.km, up: t.up, down: t.down, hours: estimateHours(e.type, t.km, t.up, t.down) };
}
async function privateOf(e) {
  return e.priv ? { ...e.priv } : null;
}


// ------------------------------------------------------------------ Startseite
function matches(e) {
  const f = state.filter;
  if (f.types.size && !f.types.has(e.type)) return false;
  if (f.status.size && !f.status.has(e.status)) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = [e.title, e.summary, e.notes, (e.links || []).map((l) => l.label).join(' '), e.stay && e.stay.name, e.place && e.place.name, (e.tourLinks || []).map((l) => l.name).join(' '),
      (e.fields || []).map((f) => [f.label, f.text, (f.items || []).join(' ')].join(' ')).join(' ')].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}
function sorted(list) {
  return [...list].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || (b.updated || 0) - (a.updated || 0));
}

function card(e) {
  const s = entryStats(e);
  const photo = e.photos && e.photos[0];
  return h('a', { class: 'card', href: '#/e/' + e.id },
    (() => {
      const th = h('div', { class: 'thumb', style: photo && dataUrl(photo.file) ? { backgroundImage: `url("${dataUrl(photo.file)}")` } : {} }, photo ? '' : ({ wandern: '🥾', bergtour: '🏔', city: '🏙', reiseziel: '📍' }[e.type] || '🚲'));
      if (photo && state.enc && !dataUrl(photo.file)) ensureFiles([photo.file]).then(() => { const u = dataUrl(photo.file); if (u) th.style.backgroundImage = `url("${u}")`; });
      return th;
    })(),
    h('div', { class: 'card-body' },
      h('div', { class: 'tags' },
        h('span', { class: 'tag t-' + e.type }, TYPES[e.type]?.label || e.type),
        h('span', { class: 'tag s-' + e.status }, STATUS[e.status] || e.status)),
      h('div', { class: 'card-title' }, e.title || 'Ohne Titel'),
      s ? h('div', { class: 'meta' },
        h('span', {}, h('b', {}, num(s.km, 1)), ' km'),
        s.up != null ? h('span', {}, h('b', {}, num(s.up)), ' hm') : null,
        h('span', {}, 'ca. ', h('b', {}, fmtHours(s.hours)))) : h('div', { class: 'meta' },
        e.place ? '📍 ' + e.place.name : 'Noch keine Strecke',
        e.type === 'reiseziel' && vorratOf(e).length ? h('span', {}, ` · ${vorratOf(e).length} ${vorratOf(e).length === 1 ? 'Tour' : 'Touren'} im Vorrat`) : null),
      e.drive ? h('div', { class: 'meta' }, h('span', {}, 'Anfahrt ', h('b', {}, fmtDrive(e.drive.min)), ' ab ', state.data.home.name)) : null));
}

function renderHome() {
  const view = $('#view');
  destroyMaps();
  const mapbox = h('div', { class: 'mapbox' });
  const cards = h('div', { class: 'cards' });
  const count = h('div', { class: 'count' });
  const verText = () => (state.version ? `Version ${state.version.version} · ${state.version.built}` : 'Version unbekannt');
  const verSpan = h('span', {}, verText());
  const footer = h('div', { class: 'footer small muted' }, 'aoTRIP · ', verSpan, ' · ',
    h('button', { class: 'linkbtn', type: 'button', onclick: async () => { await loadVersion(); verSpan.textContent = verText(); checkForUpdate(true); } }, 'Nach Update suchen'));
  setTimeout(() => { verSpan.textContent = verText(); }, 800);
  const search = h('input', { class: 'search', type: 'search', placeholder: 'Suchen …', value: state.filter.q, 'aria-label': 'Suchen' });
  const chip = (set, key, label) => {
    const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(set.has(key)) }, label);
    b.onclick = () => { set.has(key) ? set.delete(key) : set.add(key); b.setAttribute('aria-pressed', String(set.has(key))); update(); };
    return b;
  };
  view.replaceChildren(h('div', { class: 'home' },
    h('div', { class: 'mapwrap' }, mapbox),
    h('div', { class: 'listwrap' },
      h('div', { class: 'toolbar' }, search,
        h('div', { class: 'chips' }, Object.entries(TYPES).map(([k, v]) => chip(state.filter.types, k, v.label))),
        h('div', { class: 'chips' }, Object.entries(STATUS).map(([k, v]) => chip(state.filter.status, k, v))),
        count),
      cards,
      footer)));
  const map = makeMap(mapbox);
  const markers = L.layerGroup().addTo(map);
  let firstFit = true;
  function update() {
    const list = sorted(state.data.entries.filter(matches));
    count.textContent = `${list.length} von ${state.data.entries.length} Einträgen`;
    cards.replaceChildren(...(list.length ? list.map(card) : [h('div', { class: 'empty' },
      state.data.entries.length ? 'Nichts gefunden. Filter lockern?' : (state.editor ? 'Noch leer. Mit „+ Neu“ legst du die erste Tour an.' : 'Noch keine Einträge.'))]));
    markers.clearLayers();
    const pts = [];
    for (const e of list) {
      const p = startPoint(e);
      if (!p) continue;
      pts.push(p);
      const m = L.circleMarker(p, { radius: 9, weight: 3, color: '#fff', fillColor: TYPES[e.type]?.color || '#555', fillOpacity: 1 });
      m.bindPopup(() => h('div', {}, h('b', {}, e.title), h('br'), h('a', { href: '#/e/' + e.id }, 'Öffnen')));
      m.addTo(markers);
    }
    if (pts.length && firstFit) { map.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 11 }); firstFit = false; }
  }
  search.addEventListener('input', () => { state.filter.q = search.value.trim(); update(); });
  update();
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ Höhenprofil
function profileSvg(profile) {
  const W = 600, H = 150, pl = 38, pr = 8, pt = 10, pb = 22;
  const maxKm = profile[profile.length - 1][0] || 1;
  const eles = profile.map((p) => p[1]);
  let lo = Math.min(...eles), hi = Math.max(...eles);
  if (hi - lo < 40) { const m = (hi + lo) / 2; lo = m - 20; hi = m + 20; }
  const x = (km) => pl + (km / maxKm) * (W - pl - pr);
  const y = (el) => pt + (1 - (el - lo) / (hi - lo)) * (H - pt - pb);
  const line = profile.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const area = `${line}L${x(maxKm)},${H - pb}L${x(0)},${H - pb}Z`;
  const el = svg('svg', { class: 'profile', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Höhenprofil' });
  [lo, (lo + hi) / 2, hi].forEach((v) => {
    el.append(svg('line', { class: 'grid', x1: pl, x2: W - pr, y1: y(v), y2: y(v) }));
    const t = svg('text', { x: pl - 4, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = Math.round(v) + ' m'; el.append(t);
  });
  el.append(svg('path', { class: 'area', d: area }), svg('path', { class: 'line', d: line }));
  const steps = maxKm > 60 ? 20 : maxKm > 25 ? 10 : maxKm > 10 ? 5 : 2;
  for (let k = 0; k <= maxKm; k += steps) {
    const t = svg('text', { x: x(k), y: H - 6, 'text-anchor': 'middle' }); t.textContent = k + ' km'; el.append(t);
  }
  return el;
}


// ------------------------------------------------------------------ Eigene Felder
// Dateiname für den Download: „Titel - Tourname.gpx“, ohne Zeichen, die Android nicht mag
function gpxFileName(e, t) {
  const clean = (x) => String(x || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const a = clean(e.title), b = clean(t.name);
  const base = a && b && a !== b ? `${a} - ${b}` : (a || b || 'Tour');
  return base.slice(0, 80).trim() + '.gpx';
}
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } }
function sourceLine(f) {
  return f.source ? h('p', { class: 'small muted' }, 'Quelle: ', h('a', { href: f.source, target: '_blank', rel: 'noopener' }, hostOf(f.source))) : null;
}
// ------------------------------------------------------------------ Direkt bearbeiten (nur im Planer)
// Klick auf den Text -> Eingabefeld; Verlassen des Feldes oder Strg+Enter speichert, Esc verwirft.
function inl(e, get, set, o = {}) {
  const { tag = 'p', cls = '', placeholder = 'Hinzufügen', view = null, min = '3rem' } = o;
  const val = get();
  const content = () => (val ? (view ? view(val) : val) : null);
  if (!state.editor) return val ? h(tag, { class: cls }, content()) : null;
  const el = h(tag, { class: (cls + ' inl' + (val ? '' : ' inl-empty')).trim(), tabindex: '0', title: 'Klicken zum Bearbeiten' },
    val ? content() : placeholder);
  const start = () => {
    const ta = h('textarea', { class: 'inl-ta', style: { minHeight: min } });
    ta.value = val;
    const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight + 2, 40) + 'px'; };
    ta.oninput = fit;
    let done = false;
    const finish = async (ok) => {
      if (done) return; done = true;
      if (ok && ta.value.trim() !== val) {
        try { set(ta.value.trim()); e.updated = Date.now(); await saveData(); toast('Gespeichert', 1200); }
        catch (err) { set(val); toast('Speichern fehlgeschlagen: ' + err.message, 4000); }
      }
      ta.replaceWith(inl(e, get, set, o) || h('span'));
    };
    ta.onblur = () => finish(true);
    ta.onkeydown = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); finish(true); }
    };
    el.replaceWith(ta); fit(); ta.focus();
  };
  el.onclick = (ev) => { if (ev.target.closest('a')) return; start(); };
  el.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); start(); } };
  return el;
}

// BikeRouter: Strecke als Wegpunkte (höchstens 99) übergeben; der Router plant daraus neu
function bikerouterUrl(t, type) {
  const c = t.coords || [];
  if (c.length < 2) return null;
  const n = Math.min(99, c.length), pts = [];
  for (let i = 0; i < n; i++) pts.push(c[Math.round(i * (c.length - 1) / (n - 1))]);
  const profile = { rennrad: 'fastbike', tourenrad: 'trekking', wandern: 'hiking-mountain', bergtour: 'hiking-mountain' }[type] || 'trekking';
  const lonlats = pts.map((p) => `${p[1].toFixed(5)},${p[0].toFixed(5)}`).join(';');
  return `https://bikerouter.de/#map=11/${pts[0][0].toFixed(4)}/${pts[0][1].toFixed(4)}/standard&lonlats=${lonlats}&profile=${profile}`;
}
// Neue GPX-Datei für eine vorhandene Strecke (Name, Art, Status bleiben)
function replaceGpxButton(owner, t) {
  if (!state.editor) return null;
  const inp = h('input', { type: 'file', accept: '.gpx,application/gpx+xml', style: { display: 'none' } });
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const text = await f.text();
      const g = parseGpx(text);
      const rel = `gpx/${owner.id}-${rid()}.gpx`;
      await upload(rel, new Blob([text], { type: 'application/gpx+xml' }));
      const { name, ...stats } = g;
      Object.assign(t, stats, { file: rel });
      owner.updated = Date.now();
      if (owner.tracks && owner.tracks[0] === t && t.kind !== 'gefahren') { try { await calcDrive(owner); } catch { /* Anfahrt bleibt */ } }
      await saveData(); toast('GPX aktualisiert');
      renderDetail(e0id(owner));
    } catch (err) { toast('GPX: ' + err.message, 4000); }
  };
  return h('span', { class: 'rbtn' }, inp, h('button', { class: 'btn small', type: 'button', title: 'Überarbeitete GPX-Datei laden und diese Strecke ersetzen', onclick: () => inp.click() }, '⟳ GPX aktualisieren'));
}
const e0id = (o) => (location.hash.startsWith('#/e/') ? location.hash.slice(4) : o.id);
function trackButtons(owner, t, type) {
  const bu = bikerouterUrl(t, type || owner.type);
  return [
    t.file ? h('a', { class: 'btn small', href: dataUrl(t.file), download: gpxFileName(owner, t), title: 'GPX-Datei herunterladen (Ordner Downloads)' }, '⬇ GPX download') : null,
    bu ? h('a', { class: 'btn small', href: bu, target: '_blank', rel: 'noopener', title: 'Strecke in BikeRouter öffnen' }, '🗺 BikeRouter') : null,
    replaceGpxButton(owner, t)];
}

// Parkplätze: Google-Maps-Links für die Anfahrt, direkt unter der Titelzeile
function parkingBox(e) {
  const list = e.parking || [];
  if (!list.length && !state.editor) return null;
  const save = async (msg) => { e.updated = Date.now(); try { await saveData(); toast(msg || 'Gespeichert', 1200); } catch (err) { toast('Speichern fehlgeschlagen: ' + err.message, 4000); } };
  const redraw = () => { const nb = parkingBox(e); const old = document.querySelector('.parking'); if (old) { if (nb) old.replaceWith(nb); else old.remove(); } };
  const copy = async (u, btn) => {
    try { await navigator.clipboard.writeText(u); } catch { const t = h('textarea', {}); t.value = u; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    const o = btn.textContent; btn.textContent = 'Kopiert ✓'; setTimeout(() => { btn.textContent = o; }, 1500);
  };
  const rows = list.map((p, i) => {
    const copyBtn = h('button', { class: 'btn small', type: 'button' }, 'Link kopieren');
    copyBtn.onclick = () => copy(p.url, copyBtn);
    return h('div', { class: 'pk' },
      h('div', { class: 'pk-main' },
        state.editor ? inl(e, () => p.name || '', (v) => { p.name = v; }, { tag: 'b', placeholder: '+ Name', min: '2rem' }) : h('b', {}, p.name || hostOf(p.url)),
        state.editor && !p.name ? null : null,
        p.note || state.editor ? inl(e, () => p.note || '', (v) => { p.note = v; }, { tag: 'div', cls: 'small muted', placeholder: '+ Hinweis (z. B. kostenlos, 6 Plätze)', min: '2rem' }) : null),
      h('div', { class: 'row' },
        h('a', { class: 'btn small primary', href: p.url, target: '_blank', rel: 'noopener' }, '📍 In Karten-App öffnen'),
        copyBtn,
        state.editor ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (!confirm('Parkplatz entfernen?')) return; e.parking.splice(i, 1); await save('Entfernt'); redraw(); } }, 'Entfernen') : null));
  });
  let form = null;
  if (state.editor) {
    const url = h('input', { type: 'url', placeholder: 'Google-Maps-Link einfügen (https://maps.app.goo.gl/…)' });
    const name = h('input', { type: 'text', placeholder: 'Name (optional, z. B. Parkplatz Ortsmitte)' });
    const add = async () => {
      const u = url.value.trim();
      if (!/^https?:\/\/\S+$/.test(u)) { toast('Bitte einen vollständigen Link einfügen (https://…)', 3000); return; }
      e.parking = e.parking || [];
      e.parking.push({ id: 'p' + Date.now().toString(36), name: name.value.trim(), url: u, note: '' });
      await save('Parkplatz gespeichert'); redraw();
    };
    url.onkeydown = name.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } };
    url.onpaste = () => setTimeout(() => { if (/^https?:\/\/\S+$/.test(url.value.trim()) && !name.value) name.focus(); }, 0);
    form = h('div', { class: 'pk-form' }, url, name, h('button', { class: 'btn small', type: 'button', onclick: add }, '+ Parkplatz hinzufügen'));
  }
  return h('div', { class: 'parking' }, h('h2', {}, '🅿 Parkplätze'), ...rows, form);
}

function fieldBlocks(e) {
  return (e.fields || []).map((f) => {
    const head = inl(e, () => f.label || '', (v) => { f.label = v; }, { tag: 'h2', placeholder: '+ Überschrift', min: '2rem' });
    const txt = (ph) => inl(e, () => f.text || '', (v) => { f.text = v; }, { placeholder: ph });
    if (f.type === 'link') {
      const edit = state.editor ? h('button', { class: 'btn small', type: 'button', style: { marginLeft: '.6rem' }, onclick: async () => {
        const t = prompt('Linktext', f.title || ''); if (t === null) return;
        const u = prompt('Adresse', f.url || ''); if (u === null) return;
        const old = [f.title, f.url]; f.title = t.trim(); f.url = u.trim() || f.url;
        try { e.updated = Date.now(); await saveData(); toast('Gespeichert', 1200); renderDetail(e.id); } catch (err) { [f.title, f.url] = old; toast('Speichern fehlgeschlagen', 3000); }
      } }, '✎') : null;
      return h('div', { class: 'block' }, head, h('p', {}, h('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.title || hostOf(f.url)), edit), txt('+ Notiz zum Link'));
    }
    if (f.type === 'list') {
      const list = inl(e, () => (f.items || []).join('\n'), (v) => { f.items = v.split('\n').map((x) => x.trim()).filter(Boolean); },
        { tag: 'div', placeholder: '+ Punkte eintragen (einer pro Zeile)', view: () => h('ul', { class: 'bul' }, (f.items || []).map((i) => h('li', {}, i))), min: '6rem' });
      return h('div', { class: 'block' }, head, list, sourceLine(f));
    }
    if (f.type === 'image') {
      const box = h('div', { class: 'block' }, head);
      const u = dataUrl(f.file);
      box.append(u ? h('img', { class: 'fimg', alt: f.label || '', src: u, onclick: () => showPhoto(u) }) : h('p', { class: 'muted' }, 'Bild nicht lesbar.'), sourceLine(f));
      return box;
    }
    return h('div', { class: 'block' }, head, txt('+ Text eintragen'), sourceLine(f));
  });
}

// ------------------------------------------------------------------ Detail
async function renderDetail(id) {
  const e = byId(id);
  const view = $('#view');
  destroyMaps();
  if (!e) { view.replaceChildren(h('div', { class: 'empty' }, 'Eintrag nicht gefunden. ', h('a', { href: '#/' }, 'Zur Übersicht'))); return; }
  if (state.enc) await ensureFiles([e, ...(e.linkedTours || []).map(byId).filter(Boolean)].flatMap(filesOf));
  const priv = await privateOf(e);
  const tracks = e.tracks || [];
  const s = entryStats(e);
  const kids = [];

  kids.push(h('div', { class: 'dhead' },
    h('div', { class: 'navrow' },
      h('a', { class: 'back', href: '#/' }, '← Übersicht'),
      state.editor ? h('a', { class: 'btn small', href: '#/edit/' + e.id }, 'Bearbeiten') : null),
    h('div', { class: 'tags' },
      h('span', { class: 'tag t-' + e.type }, TYPES[e.type]?.label || e.type),
      h('span', { class: 'tag s-' + e.status }, STATUS[e.status] || e.status)),
    h('h1', {}, e.title),
    parkingBox(e),
    e.place ? h('p', { class: 'muted' }, '📍 ' + e.place.name) : null,
    inl(e, () => e.summary || '', (v) => { e.summary = v; }, { cls: 'summary', placeholder: '+ Kurzbeschreibung hinzufügen' }),
  ));

  if (s || e.drive) {
    const stat = (k, v) => h('div', { class: 'stat' }, h('div', { class: 'v' }, v), h('div', { class: 'k' }, k));
    const t0 = primaryTrack(e);
    kids.push(h('div', { class: 'stats' },
      s ? stat('Länge', num(s.km, 1) + ' km') : null,
      s && s.up != null ? stat('Aufstieg', num(s.up) + ' m') : null,
      s && s.down != null ? stat('Abstieg', num(s.down) + ' m') : null,
      s && t0 && t0.max != null ? stat('Höchster Punkt', num(t0.max) + ' m') : null,
      s ? stat('Dauer (geschätzt)', 'ca. ' + fmtHours(s.hours)) : null,
      e.drive ? stat('Anfahrt ab ' + state.data.home.name, fmtDrive(e.drive.min) + ' · ' + e.drive.km + ' km') : null));
  }

  { const rb = e.type !== 'reiseziel' ? ridesBlock(e) : null; if (rb) kids.push(rb); }

  if (e.photos && e.photos.length) {
    kids.push(h('div', { class: 'photos' }, e.photos.map((p) =>
      h('img', { src: dataUrl(p.file), alt: p.caption || e.title, loading: 'lazy', onclick: () => showPhoto(dataUrl(p.file)) }))));
  }

  // Reiseziel: Ort auf der Karte, Touren aus dem Vorrat wählbar
  if (e.type === 'reiseziel') {
    const pp = placePoint(e);
    const mapbox = h('div', { class: 'mapbox' });
    kids.push(h('div', { class: 'dmap' }, mapbox));
    let select = () => {};
    const vorrat = vorratOf(e);
    if (vorrat.length) {
      const detailBox = h('div', { class: 'tourdetail' });
      const items = vorrat.map(({ t, type: ty, label, link }, i) => {
        if (link) {
          const hrs = link.km ? estimateHours(ty, link.km, link.up || 0, link.up || 0) : null;
          return h('a', { class: 'tour', href: link.url, target: '_blank', rel: 'noopener' },
            h('span', { class: 'tag t-' + ty }, TYPES[ty]?.label || ty),
            h('b', {}, label + ' ↗'),
            h('span', { class: 'muted small' }, hostOf(link.url) + (link.km ? ` · ${num(link.km, 1)} km` : '') + (link.up ? ` · ↑ ${num(link.up)} m` : '') + (hrs ? ` · ca. ${fmtHours(hrs)}` : '')));
        }
        const hrs = estimateHours(ty, t.km, t.up, t.down);
        return h('button', { class: 'tour', type: 'button', 'aria-pressed': 'false', onclick: () => select(i) },
          h('span', { class: 'tag t-' + ty }, TYPES[ty]?.label || ty),
          h('b', {}, label),
          h('span', { class: 'muted small' }, `${num(t.km, 1)} km` + (t.up != null ? ` · ↑ ${num(t.up)} m` : '') + ` · ca. ${fmtHours(hrs)}`));
      });
      kids.push(h('div', { class: 'block' }, h('h2', {}, `Tourenvorrat (${vorrat.length})`),
        h('p', { class: 'small muted' }, 'Tippe eine Tour an, dann erscheint sie auf der Karte. Nochmal tippen blendet sie aus. Mit ↗ markierte Einträge öffnen die Seite, auf der die Tour liegt (z. B. Komoot).'),
        h('div', { class: 'vorrat' }, items), detailBox));
      let sel = -1, line = null, map2 = null;
      select = (i) => {
        if (!map2) return;
        if (line) { map2.removeLayer(line); line = null; }
        sel = sel === i ? -1 : i;
        items.forEach((b, j) => b.setAttribute('aria-pressed', String(j === sel)));
        if (sel < 0) { detailBox.replaceChildren(); if (pp) map2.setView(pp, 10); return; }
        const { t, type: ty, label, entry: src } = vorrat[sel];
        line = L.polyline(t.coords, { color: '#2f6f8f', weight: 5, opacity: .95 }).addTo(map2);
        const b = line.getBounds(); if (pp) b.extend(pp);
        map2.fitBounds(b.pad(0.1));
        detailBox.replaceChildren(
          h('h2', {}, label),
          t.profile ? profileSvg(t.profile) : h('p', { class: 'muted' }, 'Diese GPX-Datei enthält keine Höhen.'),
          h('p', { class: 'small muted' }, `${num(t.km, 1)} km` + (t.up != null ? ` · ↑ ${num(t.up)} m · ↓ ${num(t.down)} m` : '') + ` · ca. ${fmtHours(estimateHours(ty, t.km, t.up, t.down))}`),
          h('div', { class: 'row' },
            ...trackButtons(src || e, t, ty),
            src ? h('a', { class: 'btn small', href: '#/e/' + src.id }, 'Zur Tagestour') : null));
      };
      queueMicrotask(() => { map2 = makeMap(mapbox); if (pp) { L.marker(pp).bindTooltip(e.place.name).addTo(map2); map2.setView(pp, 10); } });
    } else {
      queueMicrotask(() => { const m = makeMap(mapbox); if (pp) { L.marker(pp).bindTooltip(e.place.name).addTo(m); m.setView(pp, 10); } });
    }
  }

  // Planungsgrundlage (Link zu Komoot o. ä.) bei Tagestouren
  if (e.type !== 'reiseziel' && (e.tourLinks || []).length) {
    kids.push(h('div', { class: 'block' }, h('h2', {}, 'Planungsgrundlage'),
      h('div', { class: 'vorrat' }, e.tourLinks.map((l) => {
        const hrs = l.km ? estimateHours(e.type, l.km, l.up || 0, l.up || 0) : null;
        return h('a', { class: 'tour', href: l.url, target: '_blank', rel: 'noopener' },
          h('b', {}, (l.name || hostOf(l.url)) + ' ↗'),
          h('span', { class: 'muted small' }, hostOf(l.url) + (l.km ? ` · ${num(l.km, 1)} km` : '') + (l.up ? ` · ↑ ${num(l.up)} m` : '') + (hrs ? ` · ca. ${fmtHours(hrs)}` : '')));
      }))));
  }

  // Karte + Strecken
  if (e.type !== 'reiseziel' && tracks.length) {
    const mapbox = h('div', { class: 'mapbox' });
    kids.push(h('div', { class: 'dmap' }, mapbox));
    const profileBox = h('div', { class: 'block' });
    const tabs = h('div', { class: 'tabs' });
    kids.push(tabs, profileBox);
    queueMicrotask(() => {
      const map = makeMap(mapbox);
      const group = L.featureGroup().addTo(map);
      const lines = tracks.map((t) => {
        const gefahren = t.kind === 'gefahren';
        const pl = L.polyline(t.coords, { color: gefahren ? '#d9822b' : '#2f6f8f', weight: gefahren ? 4 : 5, opacity: .9, dashArray: gefahren ? '8 8' : null }).addTo(group);
        return pl;
      });
      const p0 = primaryTrack(e);
      if (p0) {
        L.circleMarker(p0.coords[0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2e8b57', fillOpacity: 1 }).bindTooltip('Start').addTo(group);
        L.circleMarker(p0.coords[p0.coords.length - 1], { radius: 8, color: '#fff', weight: 3, fillColor: '#c0392b', fillOpacity: 1 }).bindTooltip('Ziel').addTo(group);
      }
      if (priv && priv.lat != null && priv.lon != null) {
        L.marker([priv.lat, priv.lon]).bindTooltip(e.stay?.name || 'Übernachtung').addTo(group);
      }
      map.fitBounds(group.getBounds().pad(0.1));
      const show = (i) => {
        const t = tracks[i];
        lines.forEach((l, j) => l.setStyle({ opacity: j === i ? 1 : .35 }));
        tabs.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
        profileBox.replaceChildren(
          h('h2', {}, t.name || 'Strecke'),
          t.profile ? profileSvg(t.profile) : h('p', { class: 'muted' }, 'Diese GPX-Datei enthält keine Höhen.'),
          h('p', { class: 'small muted' }, `${num(t.km, 1)} km`, t.up != null ? ` · ↑ ${num(t.up)} m · ↓ ${num(t.down)} m` : '', t.kind === 'gefahren' ? ' · tatsächlich gefahren' : ' · geplant'),
          h('div', { class: 'row' }, ...trackButtons(e, t, e.type)));
      };
      tabs.replaceChildren(...tracks.map((t, i) => h('button', { class: 'chip', type: 'button', onclick: () => show(i) },
        (t.kind === 'gefahren' ? '↯ ' : '') + (t.name || 'Strecke ' + (i + 1)))));
      if (tracks.length === 1) tabs.hidden = true;
      show(Math.max(0, tracks.indexOf(primaryTrack(e))));
    });
  }

  // Eintrag ohne GPX: nur der Ort auf der Karte
  if (e.type !== 'reiseziel' && !tracks.length && placePoint(e)) {
    const mapbox = h('div', { class: 'mapbox' });
    kids.push(h('div', { class: 'dmap' }, mapbox));
    queueMicrotask(() => { const m = makeMap(mapbox); const pp = placePoint(e); L.marker(pp).bindTooltip(e.place.name).addTo(m); m.setView(pp, 10); });
  }

  // Jahreszeit
  if (e.months && e.months.length) {
    kids.push(h('div', { class: 'block' }, h('h2', {}, 'Beste Jahreszeit'),
      h('div', { class: 'months' }, MONTHS.map((m, i) => h('span', { class: e.months.includes(i + 1) ? 'on' : '' }, m)))));
  }

  if (e.notes || state.editor) kids.push(h('div', { class: 'block notes' }, h('h2', {}, 'Notizen'), inl(e, () => e.notes || '', (v) => { e.notes = v; }, { placeholder: '+ Notizen hinzufügen', min: '5rem' })));
  kids.push(...fieldBlocks(e));

  if (e.links && e.links.length) {
    kids.push(h('div', { class: 'block' }, h('h2', {}, 'Links'),
      h('ul', { class: 'linklist' }, e.links.map((l) => h('li', {}, h('a', { href: l.url, target: '_blank', rel: 'noopener' }, l.label || l.url))))));
  }

  // Übernachtung
  if (e.stay) {
    kids.push(h('div', { class: 'block' }, h('h2', {}, 'Übernachtung'),
      h('p', {}, h('b', {}, e.stay.name || 'Übernachtungsziel')),
      e.stay.photo ? h('img', { src: dataUrl(e.stay.photo), alt: e.stay.name || 'Unterkunft', style: { maxWidth: '100%', borderRadius: '12px', margin: '.4rem 0', cursor: 'zoom-in' }, onclick: () => showPhoto(dataUrl(e.stay.photo)) }) : null,
      e.stay.note ? h('p', {}, e.stay.note) : null,
      e.stay.link ? h('p', {}, h('a', { href: e.stay.link, target: '_blank', rel: 'noopener' }, 'Webseite der Unterkunft')) : null,
      priv ? h('dl', { class: 'kv' },
        priv.address ? [h('dt', {}, 'Adresse'), h('dd', {}, priv.address)] : null,
        priv.phone ? [h('dt', {}, 'Telefon'), h('dd', {}, h('a', { href: 'tel:' + priv.phone.replace(/[^\d+]/g, '') }, priv.phone))] : null,
        priv.booking ? [h('dt', {}, 'Buchung'), h('dd', {}, priv.booking)] : null,
        priv.price ? [h('dt', {}, 'Preis'), h('dd', {}, priv.price)] : null,
        priv.lat != null ? [h('dt', {}, 'Lage'), h('dd', {}, h('a', { href: `geo:${priv.lat},${priv.lon}?q=${priv.lat},${priv.lon}` }, `${priv.lat.toFixed(5)}, ${priv.lon.toFixed(5)}`))] : null) : null,
      null));
  }

  // Rückverweis: bei welchen Reisezielen ist diese Tour vorgeschlagen?
  if (e.type !== 'reiseziel') {
    const ziele = state.data.entries.filter((z) => z.type === 'reiseziel' && (z.linkedTours || []).includes(e.id));
    if (ziele.length) {
      kids.push(h('div', { class: 'block' }, h('h2', {}, 'Vorgeschlagen bei'),
        h('ul', { class: 'linklist' }, ziele.map((z) => h('li', {}, h('a', { href: '#/e/' + z.id }, '📍 ' + z.title + (z.place ? ` (${z.place.name})` : '')))))));
    }
  }

  // Packliste (Haken bleiben auf dem Gerät)
  if (e.checklist && e.checklist.length) {
    const key = 'ar-chk-' + e.id;
    let saved = []; try { saved = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* leer */ }
    kids.push(h('div', { class: 'block' }, h('h2', {}, 'Packliste'),
      h('ul', { class: 'checks' }, e.checklist.map((item, i) => {
        const cb = h('input', { type: 'checkbox', checked: saved.includes(i) });
        cb.onchange = () => {
          const now = [...document.querySelectorAll('.checks input')].map((c, j) => (c.checked ? j : -1)).filter((j) => j >= 0);
          localStorage.setItem(key, JSON.stringify(now));
        };
        return h('li', {}, h('label', {}, cb, h('span', {}, item)));
      })),
      h('p', { class: 'small muted' }, 'Die Haken werden nur auf diesem Gerät gemerkt.')));
  }

  const isMap = (k) => k && k.classList && k.classList.contains('dmap');
  const mapKids = kids.filter(isMap), restKids = kids.filter((k) => !isMap(k));
  view.replaceChildren(h('div', { class: 'detail' + (mapKids.length ? ' split' : '') },
    h('div', { class: 'dl' }, restKids), mapKids.length ? h('div', { class: 'dr' }, mapKids) : null));
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ Fahrten (Historie)
// e.rides = [{id, date, rating, note}]; gefahrene Tracks hängen über t.ride an einer Fahrt.
function migrateRides(e) {
  if (e.rides) return;
  e.rides = [];
  const d = e.done, gt = (e.tracks || []).filter((t) => t.kind === 'gefahren');
  if ((d && (d.date || d.rating || d.note)) || gt.length) {
    const r = { id: rid(), date: (d && d.date) || '', rating: (d && d.rating) || 0, note: (d && d.note) || '' };
    e.rides.push(r); gt.forEach((t) => { t.ride = r.id; });
  }
  delete e.done;
}
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtShortDate = (s) => (s ? new Date(s + 'T12:00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const ridesSorted = (e) => (e.rides || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
const rideTracks = (e, r) => (e.tracks || []).filter((t) => t.ride === r.id);

// Dialog: neue Fahrt eintragen oder eine vorhandene ändern (Datum, Bewertung, Kommentar, gefahrene GPX-Tracks)
function rideDialog(e, r) {
  const isNew = !r;
  const dateIn = h('input', { type: 'date' });
  dateIn.value = r ? r.date : todayIso();
  const rate = h('select', {}, h('option', { value: '0' }, '–'), [1, 2, 3, 4, 5].map((n) => h('option', { value: String(n), selected: !!r && r.rating === n }, '★'.repeat(n))));
  const note = h('textarea', { placeholder: 'Wie war es?' });
  note.value = r ? r.note || '' : '';
  const files = [];
  const drop = new Set();
  let dateTouched = !isNew;
  dateIn.oninput = () => { dateTouched = true; };
  const msg = h('div', { class: 'small', style: { color: '#b3261e', minHeight: '1.2rem' } });
  const trkBox = h('div', { class: 'small' });
  const drawTracks = () => {
    const have = r ? rideTracks(e, r).filter((t) => !drop.has(t)) : [];
    trkBox.replaceChildren(
      ...have.map((t) => h('div', { class: 'row', style: { alignItems: 'center', marginTop: '.3rem' } }, h('span', {}, `${t.name || 'Track'} · ${num(t.km, 1)} km`),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => { drop.add(t); drawTracks(); } }, '✕'))),
      ...files.map((f, i) => h('div', { class: 'row', style: { alignItems: 'center', marginTop: '.3rem' } }, h('span', {}, '＋ ' + f.name),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => { files.splice(i, 1); drawTracks(); } }, '✕'))));
  };
  drawTracks();
  const gpx = h('input', { type: 'file', accept: '.gpx,application/gpx+xml', multiple: true, hidden: true });
  gpx.onchange = async () => {
    for (const f of [...gpx.files]) {
      files.push(f);
      if (!dateTouched) { try { const m = /<time>\s*(\d{4}-\d{2}-\d{2})/.exec(await f.text()); if (m) dateIn.value = m[1]; } catch { /* Datum bleibt */ } }
    }
    gpx.value = ''; drawTracks();
  };
  const lab = (t, el) => h('div', { class: 'fld' }, h('label', {}, t), el);
  const save = h('button', { class: 'btn primary', type: 'button' }, 'Speichern');
  save.onclick = async () => {
    if (!dateIn.value) { msg.textContent = 'Bitte ein Datum wählen.'; return; }
    save.disabled = true; msg.textContent = 'Speichere …';
    try {
      const ride = r || { id: rid() };
      Object.assign(ride, { date: dateIn.value, rating: +rate.value, note: note.value.trim() });
      if (isNew) (e.rides = e.rides || []).push(ride)
      if (isNew) e.status = 'erledigt';
      e.tracks = (e.tracks || []).filter((t) => !drop.has(t));
      let n = rideTracks(e, ride).length;
      for (const f of files) {
        const text = await f.text();
        const g = parseGpx(text);
        const rel = `gpx/${e.id}-${rid()}.gpx`;
        await upload(rel, new Blob([text], { type: 'application/gpx+xml' }));
        const { name, ...stats } = g;
        n++;
        e.tracks.push({ id: rid(), name: `Gefahren ${fmtShortDate(ride.date)}` + (n > 1 ? ` (${n})` : ''), kind: 'gefahren', ride: ride.id, file: rel, ...stats });
      }
      e.updated = Date.now();
      await saveData();
      closeModal(); toast('Fahrt gespeichert', 1800);
      renderDetail(e.id);
    } catch (err) { save.disabled = false; msg.textContent = 'Fehlgeschlagen: ' + err.message; }
  };
  const del = r ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
    if (!confirm('Diese Fahrt mit ihren gefahrenen Tracks löschen?')) return;
    try {
      e.rides = e.rides.filter((x) => x !== r);
      e.tracks = (e.tracks || []).filter((t) => t.ride !== r.id);
      e.updated = Date.now(); await saveData(); closeModal(); toast('Fahrt gelöscht', 1800); renderDetail(e.id);
    } catch (err) { msg.textContent = 'Fehlgeschlagen: ' + err.message; }
  } }, 'Löschen') : null;
  modal([h('h2', {}, isNew ? 'Fahrt eintragen' : 'Fahrt ändern'),
    lab('Datum', dateIn), lab('Bewertung', rate), lab('Kommentar', note),
    h('div', { class: 'fld' }, h('label', {}, 'Gefahrener Weg (GPX, auch mehrere)'), trkBox,
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => gpx.click() }, '+ GPX-Datei'), gpx)),
    msg, h('div', { class: 'row' }, save, h('button', { class: 'btn', type: 'button', onclick: closeModal }, 'Abbrechen'), del)]);
}

// Historie im Detail: neueste zuerst; „Gefahren“-Knopf nur im Planer
function ridesBlock(e) {
  const list = ridesSorted(e);
  if (!list.length && !state.editor) return null;
  const goMap = (t) => {
    const i = (e.tracks || []).indexOf(t);
    const b = document.querySelectorAll('.tabs button')[i];
    if (b) b.click();
    const m = document.querySelector('.dmap'); if (m) m.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const rows = list.map((r) => {
    const ts = rideTracks(e, r);
    const km = ts.reduce((a, t) => a + (t.km || 0), 0);
    return h('div', { class: 'ride' },
      h('div', { class: 'ride-h' },
        h('b', {}, r.date ? fmtDate(r.date) : 'Ohne Datum'),
        r.rating ? h('span', { class: 'stars', 'aria-label': r.rating + ' von 5 Sternen' }, '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating)) : null,
        km ? h('span', { class: 'muted small' }, num(km, 1) + ' km') : null),
      r.note ? h('p', { class: 'ride-n' }, r.note) : null,
      h('div', { class: 'row' },
        ...ts.map((t) => h('button', { class: 'btn small', type: 'button', onclick: () => goMap(t) }, '↯ ' + (ts.length > 1 ? (t.name || 'Track') : 'Auf Karte'))),
        state.editor ? h('button', { class: 'btn small', type: 'button', onclick: () => rideDialog(e, r) }, 'Ändern') : null,
        state.editor && !ts.length ? h('button', { class: 'btn small', type: 'button', onclick: () => rideDialog(e, r) }, '+ Track nachtragen') : null));
  });
  const years = new Set(list.filter((r) => r.date).map((r) => r.date.slice(0, 4))).size;
  return h('div', { class: 'block rides' },
    h('div', { class: 'ride-top' }, h('h2', {}, list.length ? `Fahrten (${list.length}${years > 1 ? ' in ' + years + ' Jahren' : ''})` : 'Fahrten'),
      state.editor ? h('button', { class: 'btn gefahren' + (list.length ? ' done' : ''), type: 'button', title: list.length ? 'Weitere Fahrt eintragen' : 'Fahrt eintragen', onclick: () => rideDialog(e, null) }, list.length ? '✓ Gefahren' : 'Gefahren') : null),
    list.length ? rows : h('p', { class: 'muted small' }, 'Noch keine Fahrt eingetragen.'));
}

function showPhoto(src) {
  const ov = $('#overlay');
  ov.replaceChildren(h('img', { src, alt: '' }));
  ov.hidden = false;
  ov.onclick = closeModal;
}

// ------------------------------------------------------------------ Editor
function newEntry() {
  return { id: 't' + Date.now().toString(36), title: '', type: 'rennrad', status: 'idee', summary: '', notes: '', months: [], links: [], checklist: [], photos: [], tracks: [], drive: null, stay: null, rides: [], updated: Date.now() };
}

async function resizeImage(file, max = 1600) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  }
  const w = bmp.width || bmp.naturalWidth, hgt = bmp.height || bmp.naturalHeight;
  const sc = Math.min(1, max / Math.max(w, hgt));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * sc); cv.height = Math.round(hgt * sc);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  cx.drawImage(bmp, 0, 0, cv.width, cv.height);
  return new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.82));
}

async function calcDrive(e) {
  const p = startPoint(e);
  if (!p) throw new Error('Erst einen Ort wählen oder eine GPX-Strecke hinzufügen.');
  const hm = state.data.home;
  const url = `https://router.project-osrm.org/route/v1/driving/${hm.lon},${hm.lat};${p[1]},${p[0]}?overview=false`;
  const r = await fetch(url);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes[0]) throw new Error('Keine Fahrstrecke gefunden.');
  e.drive = { min: Math.round(j.routes[0].duration / 60), km: Math.round(j.routes[0].distance / 1000) };
}

async function renderEdit(id) {
  const view = $('#view');
  destroyMaps();
  if (!state.editor) { location.hash = '#/'; return; }
  const isNew = id === 'new';
  const orig = isNew ? null : byId(id);
  if (!isNew && !orig) { location.hash = '#/'; return; }
  const e = isNew ? newEntry() : structuredClone(orig);
  migrateRides(e);
  e.fields = e.fields || [];
  e.linkedTours = e.linkedTours || [];
  e.tourLinks = e.tourLinks || [];
  e.months = e.months || []; e.photos = e.photos || []; e.tracks = e.tracks || []; e.links = e.links || []; e.checklist = e.checklist || [];
  await ensureFiles(filesOf(e));
  let priv = (await privateOf(e)) || {};
  let privTouched = false;
  const root = h('div', { class: 'edit' });
  view.replaceChildren(root);

  let pendingFocus = null;
  let pendingTourLink = null;
  const trackOpts = { kind: 'plan', type: 'wandern' };
  async function addGpxFile(f) {
    try {
      const text = await f.text();
      const g = parseGpx(text);
      const rel = `gpx/${e.id}-${rid()}.gpx`;
      await upload(rel, new Blob([text], { type: 'application/gpx+xml' }));
      const { name, ...stats } = g;
      const isZiel = e.type === 'reiseziel';
      e.tracks.push({ id: rid(), name: name || f.name.replace(/\.gpx$/i, ''), kind: isZiel ? 'plan' : trackOpts.kind, ...(isZiel ? { type: trackOpts.type } : {}), file: rel, ...stats });
      if (!isZiel && !e.drive && trackOpts.kind === 'plan') { try { await calcDrive(e); } catch { /* später per Knopf */ } }
      if (!e.title && !isZiel) e.title = name || f.name.replace(/\.gpx$/i, '');
    } catch (err) { toast(`${f.name}: ${err.message}`, 4000); }
  }
  async function addImageField(src, source, alt) {
    let blob;
    if (src instanceof Blob) blob = src;
    else if (src.startsWith('data:')) blob = await (await fetch(src)).blob();
    else {
      blob = null;
      try { const r = await fetch(src, { mode: 'cors' }); if (r.ok) { const b = await r.blob(); if (b.type.startsWith('image/')) blob = b; } } catch { /* Seite sperrt */ }
      if (!blob) throw new Error('Diese Seite erlaubt kein direktes Laden des Bildes. Bitte das Bild speichern und hier als Datei hineinziehen oder über „+ Bild“ hinzufügen.');
    }
    const jpeg = await resizeImage(blob);
    const rel = `photos/${e.id}-${rid()}.jpg`;
    await upload(rel, jpeg);
    e.fields.push({ id: rid(), type: 'image', label: alt || '', file: rel, source: source || (typeof src === 'string' && /^https?:/.test(src) ? src : '') });
  }
  const newField = (type) => ({ id: rid(), type, label: '', text: '', items: [], url: '', title: '', source: '' });
  const IMG_RE = /\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i;
  async function handleDrop(ev, target, mode) {
    const dt = ev.dataTransfer;
    if (!dt) return;
    const html = dt.getData('text/html');
    const uriList = (dt.getData('text/uri-list') || '').split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('#')) || '';
    const moz = (dt.getData('text/x-moz-url') || '').split('\n');
    const plain = (dt.getData('text/plain') || '').trim();
    const doc = html ? new DOMParser().parseFromString(html, 'text/html') : null;
    const before = e.fields.length + e.tracks.length + e.tourLinks.length;
    try {
      const files = [...dt.files];
      if (files.length) {
        for (const f of files) {
          if (/\.gpx$/i.test(f.name)) await addGpxFile(f);
          else if (f.type.startsWith('image/')) await addImageField(f, '', f.name.replace(/\.[^.]+$/, ''));
        }
      } else {
        const imgs = doc ? [...doc.querySelectorAll('img')].slice(0, 8) : [];
        const urlOnly = /^https?:\/\/\S+$/.test(plain);
        if (imgs.length && (!plain || urlOnly || plain.length < 120)) {
          for (const im of imgs) {
            const src = im.getAttribute('src');
            if (!src) continue;
            const a = im.closest('a');
            await addImageField(src, a && a.href && /^https?:/.test(a.href) ? a.href : '', im.getAttribute('alt') || '');
          }
        } else if (uriList || moz[0] || urlOnly) {
          const url = uriList || moz[0] || plain;
          if (IMG_RE.test(url)) await addImageField(url, '', '');
          else {
            const a = doc && doc.querySelector('a');
            const title = (moz[1] || (a && a.textContent) || '').trim();
            if (mode === 'tour') { const l = { id: rid(), name: title || hostOf(url), url, type: e.type === 'reiseziel' ? trackOpts.type : e.type, km: 0, up: 0 }; e.tourLinks.push(l); }
            else if (target && target.type === 'link') { target.url = url; if (title && !target.title) target.title = title; }
            else { const f = newField('link'); f.url = url; f.title = title || hostOf(url); e.fields.push(f); pendingFocus = f.id; }
          }
        } else if (plain) {
          const lines = plain.split(/\n+/).map((l) => l.trim()).filter(Boolean);
          if (target && target.type === 'text') target.text = (target.text ? target.text + '\n\n' : '') + plain;
          else if (target && target.type === 'list') target.items = [...(target.items || []), ...lines.map((l) => l.replace(/^([•\-*–·]|\d+[.)])\s+/, ''))];
          else if (target && target.type === 'link') target.text = (target.text ? target.text + '\n\n' : '') + plain;
          else {
            const bulleted = lines.length >= 2 && lines.every((l) => /^([•\-*–·]|\d+[.)])\s+/.test(l));
            if (bulleted) { const f = newField('list'); f.items = lines.map((l) => l.replace(/^([•\-*–·]|\d+[.)])\s+/, '')); e.fields.push(f); pendingFocus = f.id; }
            else {
              const f = newField('text');
              if (lines.length >= 2 && lines[0].length <= 70 && !/[.!?:]$/.test(lines[0])) { f.label = lines[0]; f.text = lines.slice(1).join('\n\n'); }
              else f.text = plain;
              e.fields.push(f); pendingFocus = f.id;
            }
          }
        } else { toast('Dazu ist nichts zum Übernehmen angekommen.'); return; }
      }
    } catch (err) { toast('Übernehmen fehlgeschlagen: ' + err.message, 4500); }
    if (e.fields.length + e.tracks.length + e.tourLinks.length !== before || target) { toast('Übernommen'); draw(); }
  }
  // Ziehen auf die Seite darf nie die Seite verlassen; Eingabefelder behalten ihr normales Verhalten
  root.addEventListener('dragover', (ev) => { if (!ev.target.closest('input,textarea')) { ev.preventDefault(); root.classList.add('dragging'); } });
  root.addEventListener('dragleave', (ev) => { if (!root.contains(ev.relatedTarget)) root.classList.remove('dragging'); });
  root.addEventListener('drop', (ev) => {
    root.classList.remove('dragging');
    if (ev.target.closest('input,textarea')) return;
    ev.preventDefault();
    const fieldEl = ev.target.closest('[data-fid]');
    const target = fieldEl ? e.fields.find((f) => f.id === fieldEl.dataset.fid) : null;
    handleDrop(ev, target, ev.target.closest('[data-tourdrop]') ? 'tour' : null);
  });

  const bind = (input, get, set) => { input.value = get() ?? ''; input.addEventListener('input', () => set(input.value)); return input; };
  const fld = (label, input, hint) => h('div', { class: 'fld' }, h('label', {}, label), input, hint ? h('div', { class: 'small muted' }, hint) : null);

  function draw() {
    const scroll = window.scrollY;
    destroyMaps();
    const statusSel = h('select', {}, Object.entries(STATUS).map(([k, v]) => h('option', { value: k, selected: e.status === k }, v)));
    statusSel.onchange = () => { e.status = statusSel.value; };
    const typeSel = h('select', {}, Object.entries(TYPES).map(([k, v]) => h('option', { value: k, selected: e.type === k }, v.label)));
    typeSel.onchange = () => { e.type = typeSel.value; draw(); };

    // Monate
    const monthChips = h('div', { class: 'mchips' }, MONTHS.map((m, i) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(e.months.includes(i + 1)) }, m);
      b.onclick = () => {
        const n = i + 1;
        e.months = e.months.includes(n) ? e.months.filter((x) => x !== n) : [...e.months, n].sort((a, b2) => a - b2);
        b.setAttribute('aria-pressed', String(e.months.includes(n)));
      };
      return b;
    }));

    // Links, Packliste
    const linksTa = h('textarea', { placeholder: 'Bezeichnung | https://…   (eine Zeile je Link)' });
    linksTa.value = (e.links || []).map((l) => `${l.label} | ${l.url}`).join('\n');
    linksTa.oninput = () => {
      e.links = linksTa.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const [a, ...rest] = l.split('|');
        if (!rest.length) { let host = a; try { host = new URL(a).hostname; } catch { /* roh */ } return { label: host, url: a.trim() }; }
        return { label: a.trim(), url: rest.join('|').trim() };
      });
    };
    const checkTa = h('textarea', { placeholder: 'Eine Zeile je Punkt' });
    checkTa.value = (e.checklist || []).join('\n');
    checkTa.oninput = () => { e.checklist = checkTa.value.split('\n').map((l) => l.trim()).filter(Boolean); };

    // Fotos
    const photoInput = h('input', { type: 'file', accept: 'image/*', multiple: true });
    photoInput.onchange = async () => {
      const files = [...photoInput.files];
      for (const f of files) {
        try {
          const blob = await resizeImage(f);
          const rel = `photos/${e.id}-${rid()}.jpg`;
          await upload(rel, blob);
          e.photos.push({ file: rel });
        } catch (err) { toast('Foto fehlgeschlagen: ' + err.message); }
      }
      draw();
    };
    const photoGrid = h('div', { class: 'thumbs' }, e.photos.map((p, i) =>
      h('figure', {}, h('img', { src: dataUrl(p.file), alt: '' }),
        h('figcaption', {},
          i > 0 ? h('button', { class: 'btn', type: 'button', onclick: () => { e.photos.unshift(e.photos.splice(i, 1)[0]); draw(); } }, 'Titelbild') : h('span', { class: 'small muted' }, 'Titelbild'),
          h('button', { class: 'btn danger', type: 'button', onclick: () => { e.photos.splice(i, 1); draw(); } }, '✕')))));

    // Strecken
    const isZiel = e.type === 'reiseziel';
    const tourTypeSel = h('select', {}, Object.entries(TYPES).filter(([k]) => k !== 'reiseziel').map(([k, v]) => h('option', { value: k, selected: trackOpts.type === k }, v.label)));
    tourTypeSel.onchange = () => { trackOpts.type = tourTypeSel.value; };
    const gpxInput = h('input', { type: 'file', accept: '.gpx,application/gpx+xml', multiple: true });
    gpxInput.onchange = async () => {
      for (const f of [...gpxInput.files]) await addGpxFile(f);
      draw();
    };
    const trackList = e.tracks.map((t, i) => {
      const nm = h('input', { type: 'text' });
      nm.value = t.name || '';
      nm.oninput = () => { t.name = nm.value; };
      const tsel = isZiel ? h('select', {}, Object.entries(TYPES).filter(([k]) => k !== 'reiseziel').map(([k, v]) => h('option', { value: k, selected: (t.type || 'wandern') === k }, v.label))) : null;
      if (tsel) tsel.onchange = () => { t.type = tsel.value; };
      return h('div', { class: 'trk' }, nm, tsel,
        h('div', { class: 'small muted' }, `${isZiel ? '' : (t.kind === 'gefahren' ? 'Gefahren · ' : 'Geplant · ')}${num(t.km, 1)} km` + (t.up != null ? ` · ↑ ${num(t.up)} m ↓ ${num(t.down)} m` : ' · ohne Höhen')),
        h('div', { class: 'row' },
          h('button', { class: 'btn small danger', type: 'button', onclick: () => { e.tracks.splice(i, 1); draw(); } }, 'Entfernen')));
    });
    // Links zu Touren auf anderen Seiten (Komoot u. ä.) im Tourenvorrat
    let tlBox = null;
    {
      const rows = e.tourLinks.map((l, i) => {
        const nm = bind(h('input', { type: 'text', placeholder: 'Name der Tour' }), () => l.name, (v) => { l.name = v; });
        const url = bind(h('input', { type: 'url', placeholder: 'https://www.komoot.de/tour/…' }), () => l.url, (v) => { l.url = v; });
        const ty = h('select', {}, Object.entries(TYPES).filter(([k]) => k !== 'reiseziel').map(([k, v]) => h('option', { value: k, selected: (l.type || 'wandern') === k }, v.label)));
        ty.onchange = () => { l.type = ty.value; };
        const km = bind(h('input', { type: 'number', step: '0.1', min: '0', placeholder: 'km (optional)' }), () => l.km || '', (v) => { l.km = v ? +v : 0; });
        const up = bind(h('input', { type: 'number', step: '1', min: '0', placeholder: 'Höhenmeter (optional)' }), () => l.up || '', (v) => { l.up = v ? +v : 0; });
        return h('div', { class: 'trk', 'data-lid': l.id }, nm, url, isZiel ? ty : null, h('div', { class: 'row' }, km, up),
          h('div', { class: 'row' }, h('button', { class: 'btn small danger', type: 'button', onclick: () => { e.tourLinks.splice(i, 1); draw(); } }, 'Entfernen')));
      });
      tlBox = h('div', { class: 'fld', 'data-tourdrop': '1' }, h('div', { class: 'lbl' }, isZiel ? 'Links zu Touren auf anderen Seiten (Komoot o. ä.)' : 'Planungsgrundlage: Link zur Tour (Komoot o. ä.)'),
        h('div', { class: 'small muted' }, isZiel ? 'Adresse einfügen oder den Link aus der Browser-Adresszeile hierher ziehen. Die Strecke selbst bleibt auf der anderen Seite.' : 'Die Tour, nach der du planst. Adresse einfügen oder den Link hierher ziehen. Später kannst du die GPX-Datei hochladen, der Link bleibt als Grundlage stehen.'),
        ...rows,
        h('button', { class: 'btn small', type: 'button', onclick: () => { const l = { id: rid(), name: '', url: '', type: isZiel ? trackOpts.type : e.type, km: 0, up: 0 }; e.tourLinks.push(l); pendingTourLink = l.id; draw(); } }, '+ Link hinzufügen'));
    }

    // Vorhandene Tagestouren als Vorschlag verknüpfen (nur beim Reiseziel)
    let linkBox = null;
    if (isZiel) {
      const eligible = state.data.entries.filter((x) => x.type !== 'reiseziel' && x.id !== e.id && !e.linkedTours.includes(x.id) && (x.tracks || []).some((t) => t.kind !== 'gefahren'));
      const pick = h('select', {}, h('option', { value: '' }, eligible.length ? '– Tagestour wählen –' : 'Keine weiteren Tagestouren vorhanden'),
        eligible.map((x) => { const t = primaryTrack(x); return h('option', { value: x.id }, `${x.title} (${TYPES[x.type]?.label || x.type}, ${num(t.km, 1)} km)`); }));
      const addBtn2 = h('button', { class: 'btn small', type: 'button', onclick: () => { if (!pick.value) return; e.linkedTours.push(pick.value); draw(); } }, 'Als Tourenvorschlag hinzufügen');
      const linked = e.linkedTours.map((id) => byId(id)).filter(Boolean);
      linkBox = h('div', { class: 'fld' }, h('div', { class: 'lbl' }, 'Vorhandene Tagestouren vorschlagen'),
        h('div', { class: 'small muted' }, 'Verknüpft nur: Änderungen an der Tagestour erscheinen auch hier.'),
        ...linked.map((x) => { const t = primaryTrack(x); return h('div', { class: 'trk' }, h('b', {}, x.title),
          h('div', { class: 'small muted' }, `${TYPES[x.type]?.label || x.type} · ${t ? num(t.km, 1) + ' km' : 'ohne Strecke'}`),
          h('div', { class: 'row' }, h('button', { class: 'btn small danger', type: 'button', onclick: () => { e.linkedTours = e.linkedTours.filter((i) => i !== x.id); draw(); } }, 'Entfernen'))); }),
        pick, addBtn2);
    }

const driveInfo = h('div', { class: 'small' }, e.drive ? `Anfahrt ab ${state.data.home.name}: ${fmtDrive(e.drive.min)}, ${e.drive.km} km` : 'Anfahrt noch nicht berechnet.');
    const driveBtn = h('button', { class: 'btn small', type: 'button' }, 'Anfahrt neu berechnen');
    driveBtn.onclick = async () => {
      driveBtn.disabled = true;
      try { await calcDrive(e); driveInfo.textContent = `Anfahrt ab ${state.data.home.name}: ${fmtDrive(e.drive.min)}, ${e.drive.km} km`; }
      catch (err) { toast('Anfahrt: ' + err.message, 4000); }
      driveBtn.disabled = false;
    };

    // Übernachtung
    const stayBox = h('div', { class: 'section' });
    const stayChk = h('input', { type: 'checkbox', checked: !!e.stay });
    stayChk.onchange = () => { e.stay = stayChk.checked ? (e.stay || { name: '', link: '', note: '', photo: '' }) : null; draw(); };
    stayBox.append(h('h2', {}, 'Übernachtungsziel (optional)'),
      h('label', { style: { display: 'flex', gap: '.6rem', alignItems: 'center', minHeight: '2.6rem' } }, stayChk, 'Diese Tour hat ein Übernachtungsziel'));
    let picker = null;
    if (e.stay) {
      const st = e.stay;
      const stPhoto = h('input', { type: 'file', accept: 'image/*' });
      stPhoto.onchange = async () => {
        try { const blob = await resizeImage(stPhoto.files[0]); const rel = `photos/${e.id}-stay-${rid()}.jpg`; await upload(rel, blob); st.photo = rel; draw(); }
        catch (err) { toast('Foto fehlgeschlagen: ' + err.message); }
      };
      stayBox.append(
        fld('Name', bind(h('input', { type: 'text' }), () => st.name, (v) => { st.name = v; })),
        fld('Link zur Unterkunft', bind(h('input', { type: 'url', placeholder: 'https://…' }), () => st.link, (v) => { st.link = v; })),
        fld('Notiz', bind(h('textarea', {}), () => st.note, (v) => { st.note = v; })),
        h('div', { class: 'fld' }, h('div', { class: 'lbl' }, 'Foto der Unterkunft'),
          st.photo ? h('div', { class: 'thumbs' }, h('figure', {}, h('img', { src: dataUrl(st.photo), alt: '' }), h('figcaption', {}, h('button', { class: 'btn danger', type: 'button', onclick: () => { st.photo = ''; draw(); } }, 'Entfernen')))) : null,
          stPhoto));
      // Adresse, Telefon, Buchung, Preis, Lage (alles verschlüsselt beim Veröffentlichen)
      const pbox = h('div', { class: 'priv' }, h('h2', {}, 'Adresse und Buchung'));
      {
        const pf = (label, key, type = 'text') => fld(label, bind(h('input', { type }), () => priv[key], (v) => { priv[key] = v; privTouched = true; }));
        pbox.append(pf('Adresse', 'address'), pf('Telefon', 'phone', 'tel'), pf('Buchungsnummer', 'booking'), pf('Preis', 'price'));
        const latlon = h('input', { type: 'text', placeholder: 'Breite, Länge – oder auf die Karte tippen' });
        latlon.value = priv.lat != null ? `${priv.lat}, ${priv.lon}` : '';
        const setLL = (lat, lon) => { priv.lat = lat; priv.lon = lon; privTouched = true; latlon.value = lat == null ? '' : `${lat.toFixed(5)}, ${lon.toFixed(5)}`; };
        latlon.onchange = () => {
          const m = latlon.value.match(/(-?\d+[.,]\d+)\s*[,; ]\s*(-?\d+[.,]\d+)/);
          if (m) { setLL(parseFloat(m[1].replace(',', '.')), parseFloat(m[2].replace(',', '.'))); placeMarker(); } else if (!latlon.value.trim()) { setLL(null, null); placeMarker(); }
        };
        const pbMap = h('div', { class: 'mapbox' });
        pbox.append(fld('Lage', latlon), h('div', { class: 'picker' }, pbMap));
        picker = { el: pbMap, setLL };
      }
      stayBox.append(pbox);
    }

    // Ort (Reiseziel ohne GPX oder zusätzlich zur Strecke)
    const placeInfo = h('div', {}, e.place ? h('b', {}, '📍 ' + e.place.name) : h('span', { class: 'muted' }, 'Noch kein Ort gewählt.'),
      e.place && e.place.full ? h('div', { class: 'small muted' }, e.place.full) : null);
    const placeQ = h('input', { type: 'text', placeholder: 'Ortsname suchen, z. B. Gardasee oder Lofoten' });
    const placeRes = h('div', { class: 'results' });
    const placeBtn = h('button', { class: 'btn', type: 'button' }, 'Suchen');
    const doSearch = async () => {
      const q = placeQ.value.trim();
      if (!q) return;
      placeBtn.disabled = true;
      placeRes.replaceChildren(h('div', { class: 'small muted' }, 'Suche läuft …'));
      try {
        const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=de&q=' + encodeURIComponent(q));
        const list = await r.json();
        placeRes.replaceChildren(...(list.length ? list.map((x) => h('button', { class: 'result', type: 'button', onclick: async () => {
          e.place = { name: x.name || x.display_name.split(',')[0], full: x.display_name, lat: +(+x.lat).toFixed(5), lon: +(+x.lon).toFixed(5) };
          if (!e.title) e.title = e.place.name;
          if (e.type === 'reiseziel' || !primaryTrack(e)) { try { await calcDrive(e); } catch { e.drive = null; } }
          draw();
        } }, h('b', {}, x.name || x.display_name.split(',')[0]), h('span', { class: 'small muted' }, ' ' + x.display_name))) : [h('div', { class: 'small muted' }, 'Nichts gefunden. Anderen Namen versuchen?')]));
      } catch (err) { placeRes.replaceChildren(h('div', { class: 'small', style: { color: '#b3261e' } }, 'Suche fehlgeschlagen: ' + err.message)); }
      placeBtn.disabled = false;
    };
    placeBtn.onclick = doSearch;
    placeQ.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); doSearch(); } });
    const placeBox = h('div', { class: 'section' }, h('h2', {}, e.type === 'reiseziel' ? 'Ort des Reiseziels' : 'Ort (optional, wenn keine GPX-Strecke da ist)'),
      placeInfo, h('div', { class: 'row', style: { marginTop: '.5rem' } }, placeQ, placeBtn), placeRes,
      e.place ? h('button', { class: 'btn small', type: 'button', style: { marginTop: '.4rem' }, onclick: () => { e.place = null; draw(); } }, 'Ort entfernen') : null);

    // Eigene Felder (aus Reiseberichten und Blogs ziehen)
    const TYPE_LABEL = { text: 'Text', link: 'Link', list: 'Liste', image: 'Bild' };
    const fieldEditors = e.fields.map((f, i) => {
      const lab = h('input', { type: 'text', class: 'flabel', placeholder: 'Überschrift (z. B. Anreise, Tipps, Essen)' });
      lab.value = f.label || '';
      lab.oninput = () => { f.label = lab.value; };
      const move = (d) => { const j = i + d; if (j < 0 || j >= e.fields.length) return; [e.fields[i], e.fields[j]] = [e.fields[j], e.fields[i]]; pendingFocus = null; draw(); };
      const head = h('div', { class: 'fhead' }, h('span', { class: 'tag' }, TYPE_LABEL[f.type]), lab,
        h('button', { class: 'btn small', type: 'button', 'aria-label': 'nach oben', onclick: () => move(-1) }, '▲'),
        h('button', { class: 'btn small', type: 'button', 'aria-label': 'nach unten', onclick: () => move(1) }, '▼'),
        h('button', { class: 'btn small danger', type: 'button', 'aria-label': 'Feld entfernen', onclick: () => { e.fields.splice(i, 1); draw(); } }, '✕'));
      const body = [];
      const ta = (get, set, ph, min) => { const t = h('textarea', { placeholder: ph, style: min ? { minHeight: min } : {} }); t.value = get(); t.oninput = () => set(t.value); return t; };
      if (f.type === 'text') body.push(ta(() => f.text || '', (v) => { f.text = v; }, 'Text einfügen oder hierher ziehen'));
      if (f.type === 'list') body.push(ta(() => (f.items || []).join('\n'), (v) => { f.items = v.split('\n').map((x) => x.trim()).filter(Boolean); }, 'Eine Zeile je Punkt'));
      if (f.type === 'link') {
        body.push(bind(h('input', { type: 'text', placeholder: 'Titel' }), () => f.title, (v) => { f.title = v; }),
          bind(h('input', { type: 'url', placeholder: 'https://…' }), () => f.url, (v) => { f.url = v; }),
          ta(() => f.text || '', (v) => { f.text = v; }, 'Notiz (optional)', '3.5rem'));
      }
      if (f.type === 'image') {
        body.push(h('img', { class: 'fimg', alt: '', src: dataUrl(f.file) }));
      }
      if (f.type !== 'link') body.push(bind(h('input', { type: 'url', class: 'fsrc', placeholder: 'Quelle (Adresse der Seite, optional)' }), () => f.source, (v) => { f.source = v; }));
      return h('div', { class: 'field', 'data-fid': f.id }, head, ...body);
    });
    const imgPick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    imgPick.onchange = async () => {
      for (const f of [...imgPick.files]) { try { await addImageField(f, '', ''); } catch (err) { toast('Bild: ' + err.message, 4000); } }
      draw();
    };
    const addBtn = (type, label) => h('button', { class: 'btn small', type: 'button', onclick: () => { const f = newField(type); e.fields.push(f); pendingFocus = f.id; draw(); } }, label);
    const fieldsBox = h('div', { class: 'section' }, h('h2', {}, 'Eigene Felder'),
      h('div', { class: 'dropzone' }, h('b', {}, 'Hierher ziehen'),
        h('span', { class: 'small' }, 'Text, Link oder Bild aus einem Reisebericht oder Blog markieren und auf diese Seite ziehen. Gezogene Bilder werden verschlüsselt gespeichert, Gäste sehen sie nicht.')),
      ...fieldEditors,
      h('div', { class: 'row', style: { marginTop: '.6rem' } }, addBtn('text', '+ Text'), addBtn('list', '+ Liste'), addBtn('link', '+ Link'),
        h('button', { class: 'btn small', type: 'button', onclick: () => imgPick.click() }, '+ Bild'), imgPick));


    const saveBtn = h('button', { class: 'btn primary', type: 'button' }, 'Speichern');
    saveBtn.onclick = () => save(saveBtn);
    const delBtn = !isNew ? h('button', { class: 'btn danger', type: 'button' }, 'Löschen') : null;
    if (delBtn) delBtn.onclick = async () => {
      if (!confirm(`„${e.title || 'Eintrag'}“ wirklich löschen? Fotos und Strecken gehen dabei auch weg.`)) return;
      state.data.entries = state.data.entries.filter((x) => x.id !== e.id);
      state.data.entries.forEach((x) => { if (x.linkedTours) x.linkedTours = x.linkedTours.filter((id) => id !== e.id); });
      await saveData(); toast('Gelöscht'); location.hash = '#/';
    };

    root.replaceChildren(
      h('a', { class: 'back', href: isNew ? '#/' : '#/e/' + e.id }, '← Zurück ohne Speichern'),
      h('h1', {}, isNew ? 'Neuer Eintrag' : 'Eintrag bearbeiten'),
      fld('Titel', bind(h('input', { type: 'text', placeholder: 'z. B. Jochpass-Runde ab Oberstdorf' }), () => e.title, (v) => { e.title = v; })),
      h('div', { class: 'row' }, fld('Art', typeSel), fld('Status', statusSel)),
      fld('Kurzbeschreibung', bind(h('textarea', { style: { minHeight: '4rem' } }), () => e.summary, (v) => { e.summary = v; })),
      placeBox,
      h('div', { class: 'section' }, h('h2', {}, isZiel ? 'Tourenvorrat (GPX-Dateien)' : 'Strecken'),
        h('div', { class: 'fld' }, h('div', { class: 'lbl' }, isZiel ? 'GPX-Dateien hinzufügen (auch mehrere auf einmal, auch per Ziehen)' : 'GPX-Datei hinzufügen (geplante Strecke; gefahrene Wege trägst du bei „✓ Gefahren“ ein)'), isZiel ? tourTypeSel : null, gpxInput),
        ...trackList, linkBox, tlBox, driveInfo, driveBtn),
      h('div', { class: 'section' }, h('h2', {}, 'Fotos'), photoInput, h('div', { style: { height: '.6rem' } }), photoGrid),
      h('div', { class: 'section' }, h('h2', {}, 'Beste Jahreszeit'), monthChips),
      fld('Notizen', bind(h('textarea', {}), () => e.notes, (v) => { e.notes = v; })),
      fld('Links', linksTa),
      fld('Packliste', checkTa),
      fieldsBox,
      stayBox,
      h('div', { class: 'savebar' }, h('a', { class: 'btn', href: isNew ? '#/' : '#/e/' + e.id }, 'Abbrechen'), delBtn, saveBtn));

    function placeMarker() {
      if (!picker) return;
      if (picker.marker) { picker.map.removeLayer(picker.marker); picker.marker = null; }
      if (priv.lat != null) picker.marker = L.marker([priv.lat, priv.lon]).addTo(picker.map);
    }
    if (picker) {
      picker.map = makeMap(picker.el, { offlineNote: false });
      const t0 = primaryTrack(e);
      if (t0) picker.map.fitBounds(L.polyline(t0.coords).addTo(picker.map).getBounds().pad(0.2));
      picker.map.on('click', (ev) => { picker.setLL(+ev.latlng.lat.toFixed(5), +ev.latlng.lng.toFixed(5)); placeMarker(); });
      if (priv.lat != null) { picker.map.setView([priv.lat, priv.lon], 13); placeMarker(); }
    }
    if (pendingTourLink) {
      const el = root.querySelector(`[data-lid="${pendingTourLink}"]`);
      pendingTourLink = null;
      if (el) { el.scrollIntoView({ block: 'center' }); const i0 = el.querySelector('input[type=url]'); if (i0) i0.focus(); return; }
    }
    if (pendingFocus) {
      const el = root.querySelector(`[data-fid="${pendingFocus}"]`);
      pendingFocus = null;
      if (el) { const t = el.querySelector('.flabel'); el.scrollIntoView({ block: 'center' }); if (t && !t.value) t.focus(); return; }
    }
    window.scrollTo(0, scroll);
  }

  async function save(btn) {
    if (!e.title.trim()) { toast('Bitte einen Titel eintragen.'); return; }
    btn.disabled = true;
    try {
      e.title = e.title.trim();
      e.updated = Date.now();
      e.tourLinks = e.tourLinks.filter((l) => l.url && l.url.trim());
      e.fields = e.fields.filter((f) => f.label || f.text || f.url || f.file || (f.items && f.items.length));
      if (e.type === 'reiseziel' && !e.place) throw new Error('Ein Reiseziel braucht einen Ort. Bitte oben den Ort suchen.');
      if (e.stay) {
        if (privTouched) {
          const has = Object.values(priv).some((v) => v !== '' && v != null);
          if (has) e.priv = { ...priv }; else delete e.priv;
        }
      } else delete e.priv;
      e.drive = e.drive || null;
      const i = state.data.entries.findIndex((x) => x.id === e.id);
      if (i >= 0) state.data.entries[i] = e; else state.data.entries.push(e);
      await saveData();
      toast('Gespeichert');
      location.hash = '#/e/' + e.id;
    } catch (err) { toast('Fehler: ' + err.message, 4500); btn.disabled = false; }
  }

  draw();
}

// ------------------------------------------------------------------ Router
function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const parts = hash.split('/').filter(Boolean);
  if (parts[0] === 'e' && parts[1]) return renderDetail(decodeURIComponent(parts[1]));
  if (parts[0] === 'edit' && parts[1]) return renderEdit(decodeURIComponent(parts[1]));
  return renderHome();
}

// ------------------------------------------------------------------ Offline
async function cacheMedia() {
  if (!('caches' in window)) return;
  try {
    const c = await caches.open('ar-media');
    const urls = new Set(Object.values(state.files).map((n) => `pub/f/${n}.bin`));
    for (const u of urls) { if (!(await c.match(u))) { try { await c.add(u); } catch { /* später */ } } }
  } catch { /* egal */ }
}

let swReg = null;
let reloading = false;

function applyUpdate() {
  const w = swReg && swReg.waiting;
  if (!w) return;
  w.postMessage('SKIP_WAITING');   // danach meldet controllerchange, die Seite lädt neu
}

function showUpdateBanner() {
  if ($('#update-banner')) return;
  const bar = h('div', { id: 'update-banner', role: 'alert' },
    h('span', {}, 'Neue Version von aoTRIP ist bereit.'),
    h('button', { class: 'btn small primary', type: 'button', onclick: applyUpdate }, 'Jetzt aktualisieren'),
    h('button', { class: 'btn small', type: 'button', onclick: () => bar.remove() }, 'Später'));
  document.body.append(bar);
}

async function checkForUpdate(manual) {
  if (!swReg) { if (manual) toast('Aktualisieren geht nur in der installierten Seite.'); return; }
  try { await swReg.update(); } catch { if (manual) toast('Keine Verbindung. Später nochmal versuchen.'); return; }
  if (swReg.waiting) showUpdateBanner();
  else if (manual && !swReg.installing) toast('Du hast die neueste Version.');
}

async function loadVersion() {
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    if (r.ok) state.version = await r.json();
  } catch { /* offline: egal */ }
}

async function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let ignoreClaim = !hadController;            // erste Installation übernimmt die Seite: kein Neuladen
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (ignoreClaim) { ignoreClaim = false; return; }
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  try { swReg = await navigator.serviceWorker.register('sw.js'); } catch { return; }
  // Beim frischen Öffnen wartet evtl. schon eine im Hintergrund geladene Version: gleich nehmen
  if (swReg.waiting && hadController) {
    const last = +sessionStorage.getItem('ar-upd') || 0;
    if (Date.now() - last > 15000) { sessionStorage.setItem('ar-upd', String(Date.now())); applyUpdate(); return; }
  }
  swReg.addEventListener('updatefound', () => {
    const nw = swReg.installing;
    if (!nw) return;
    nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(); });
  });
  // Auf Updates achten: beim Zurückkehren in die App und stündlich
  document.addEventListener('visibilitychange', () => { if (!document.hidden) swReg.update().catch(() => {}); });
  setInterval(() => swReg.update().catch(() => {}), 3600 * 1000);
  cacheMedia();
}

// ------------------------------------------------------------------ Start
async function main() {
  await loadPublished();
  loadVersion();
  refreshHeader();
  $('#btn-lock').onclick = toggleLock;
  $('#btn-theme').onclick = cycleTheme;
  window.addEventListener('beforeunload', (ev) => { if (state.dirty) { ev.preventDefault(); ev.returnValue = ''; } });
  window.addEventListener('hashchange', route);
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeModal(); });
  route();
  setupServiceWorker();
}
main();

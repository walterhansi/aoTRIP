// PIN-Schutz für private Felder: AES-GCM, Schlüssel aus der PIN (PBKDF2).
// Der abgeleitete Schlüssel liegt nicht auslesbar in IndexedDB, damit die PIN
// nur einmal je Gerät eingegeben werden muss.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64 = (buf) => {
  const a = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s);
};
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));

export async function deriveKey(pin, saltB64) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: unb64(saltB64), iterations: 250000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptJson(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct) };
}

export async function decryptJson(key, blob) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.ct));
  return JSON.parse(dec.decode(pt));
}

export async function encryptBytes(key, buf) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, buf));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0); out.set(ct, 12);
  return out;
}
export async function decryptBytes(key, buf) {
  const a = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: a.slice(0, 12) }, key, a.slice(12));
}

// ---- Schlüssel merken (IndexedDB) ----
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('aoreisen', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function saveKey(key, salt) {
  const d = await db();
  await new Promise((res, rej) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ key, salt }, 'pinkey');
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
export async function loadKey() {
  try {
    const d = await db();
    return await new Promise((res) => {
      const rq = d.transaction('kv').objectStore('kv').get('pinkey');
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => res(null);
    });
  } catch { return null; }
}
export async function clearKey() {
  const d = await db();
  await new Promise((res) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').delete('pinkey');
    tx.oncomplete = res; tx.onerror = res;
  });
}

// ---- allgemeiner Schlüssel-Wert-Speicher (Token, verschlüsselt) ----
export async function kvPut(k, v) {
  const d = await db();
  await new Promise((res, rej) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}
export async function kvGet(k) {
  try {
    const d = await db();
    return await new Promise((res) => { const rq = d.transaction('kv').objectStore('kv').get(k); rq.onsuccess = () => res(rq.result || null); rq.onerror = () => res(null); });
  } catch { return null; }
}
export async function kvDel(k) {
  const d = await db();
  await new Promise((res) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = res; tx.onerror = res; });
}

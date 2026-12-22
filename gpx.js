// GPX lesen, Länge/Höhenmeter/Profil berechnen, Dauer schätzen.

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

function dist(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Douglas-Peucker (iterativ), Toleranz in Metern
function simplify(pts, tol) {
  if (pts.length < 3) return pts.map((_, i) => i);
  const lat0 = rad(pts[0].lat);
  const xy = pts.map((p) => [rad(p.lon) * Math.cos(lat0) * R, rad(p.lat) * R]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let max = 0, idx = -1;
    const [x1, y1] = xy[s], [x2, y2] = xy[e];
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    for (let i = s + 1; i < e; i++) {
      let t = len2 ? ((xy[i][0] - x1) * dx + (xy[i][1] - y1) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = x1 + t * dx, py = y1 + t * dy;
      const d = Math.hypot(xy[i][0] - px, xy[i][1] - py);
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out = [];
  keep.forEach((k, i) => k && out.push(i));
  return out;
}

export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Die GPX-Datei ist nicht lesbar.');
  let nodes = [...doc.getElementsByTagName('trkpt')];
  if (!nodes.length) nodes = [...doc.getElementsByTagName('rtept')];
  if (nodes.length < 2) throw new Error('In der GPX-Datei sind keine Streckenpunkte.');
  const pts = nodes.map((n) => {
    const e = n.getElementsByTagName('ele')[0];
    const ele = e ? parseFloat(e.textContent) : NaN;
    return { lat: parseFloat(n.getAttribute('lat')), lon: parseFloat(n.getAttribute('lon')), ele: Number.isFinite(ele) ? ele : null };
  }).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const nm = doc.querySelector('trk > name') || doc.querySelector('rte > name') || doc.querySelector('metadata > name');
  const name = nm ? nm.textContent.trim() : '';

  // Strecke
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const totalM = cum[cum.length - 1];

  // Höhen glätten (gleitender Mittelwert) und Auf-/Abstieg mit Schwelle
  const hasEle = pts.filter((p) => p.ele !== null).length > pts.length * 0.8;
  let up = null, down = null, max = null, min = null;
  let eleS = null;
  if (hasEle) {
    // Lücken füllen
    let last = pts.find((p) => p.ele !== null).ele;
    const raw = pts.map((p) => (p.ele !== null ? (last = p.ele) : last));
    const w = 3;
    eleS = raw.map((_, i) => {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - w); j <= Math.min(raw.length - 1, i + w); j++) { s += raw[j]; c++; }
      return s / c;
    });
    up = 0; down = 0;
    let ref = eleS[0];
    const thr = 3;
    for (const e of eleS) {
      if (e - ref >= thr) { up += e - ref; ref = e; }
      else if (ref - e >= thr) { down += ref - e; ref = e; }
    }
    max = Math.max(...eleS);
    min = Math.min(...eleS);
  }

  // vereinfachte Linie für die Karte (ca. 1 Punkt je 8 m Abweichung, max. ~2500 Punkte)
  let tol = 4, idx = simplify(pts, tol);
  while (idx.length > 2500 && tol < 200) { tol *= 1.6; idx = simplify(pts, tol); }
  const coords = idx.map((i) => [+pts[i].lat.toFixed(5), +pts[i].lon.toFixed(5)]);

  // Höhenprofil: ~220 Punkte nach Strecke
  let profile = null;
  if (hasEle) {
    const n = Math.min(220, pts.length);
    profile = [];
    let j = 0;
    for (let k = 0; k < n; k++) {
      const target = (totalM * k) / (n - 1);
      while (j < cum.length - 1 && cum[j] < target) j++;
      profile.push([+(target / 1000).toFixed(2), Math.round(eleS[j])]);
    }
  }

  return {
    name,
    km: +(totalM / 1000).toFixed(1),
    up: up === null ? null : Math.round(up),
    down: down === null ? null : Math.round(down),
    max: max === null ? null : Math.round(max),
    min: min === null ? null : Math.round(min),
    coords,
    profile,
  };
}

// geschätzte Dauer in Stunden
export function estimateHours(type, km, up, down) {
  up = up || 0; down = down || 0;
  if (type === 'city') return km / 3.5; // Besichtigung mit Stopps
  if (type === 'bergtour') {
    const h = km / 3;                  // waagrecht 3 km/h
    const v = up / 250 + down / 400;   // senkrecht, gemächlicher als Wandern
    return Math.max(h, v) + Math.min(h, v) / 2;
  }
  if (type === 'wandern') {
    const h = km / 4;                 // waagrecht 4 km/h
    const v = up / 300 + down / 500;  // senkrecht (DIN 33466)
    return Math.max(h, v) + Math.min(h, v) / 2;
  }
  if (type === 'tourenrad') return km / 18 + up / 700; // gemütlicher, auch mit Gepäck
  return km / 25 + up / 900;          // Rennrad
}

export function fmtHours(h) {
  if (h == null || !Number.isFinite(h)) return '–';
  let m = Math.round(h * 60 / 5) * 5;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  if (hh === 0) return `${mm} min`;
  return `${hh} h ${String(mm).padStart(2, '0')} min`;
}

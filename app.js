import { readTags, fromName } from './id3.js';
import { parseLyrics, lineAt, findLyrics } from './lyrics.js';

const $ = s => document.querySelector(s);
const view = $('#view'), mini = $('#mini'), sheet = $('#sheet'), full = $('#full'), audio = $('#audio');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const time = s => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

function toast(msg) {
  const t = $('#toast');
  if (t.showPopover) { // repasse au-dessus des fenêtres ouvertes (iOS 17 et plus)
    t.hidePopover();
    t.showPopover();
  }
  t.textContent = msg;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidePopover?.(); t.textContent = ''; }, 3500);
}

/* ---------- Stockage sur le téléphone ---------- */

let db = null;
const connect = () => new Promise((ok, ko) => {
  const r = indexedDB.open('poche', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('tracks', { keyPath: 'id' });
    r.result.createObjectStore('playlists', { keyPath: 'id' });
    r.result.createObjectStore('files');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
// iOS coupe parfois la base quand l'appli reste en arrière-plan : on se reconnecte une fois.
async function transact(stores, mode, fn) {
  for (let again = false; ; again = true) {
    try {
      db ||= await connect();
      return await new Promise((ok, ko) => {
        const tx = db.transaction(stores, mode), r = fn(...stores.map(s => tx.objectStore(s)));
        tx.oncomplete = () => ok(r?.result);
        tx.onabort = () => ko(tx.error || r?.error); // la vraie raison (téléphone plein…) n'est connue qu'ici
      });
    } catch (e) {
      if (again || e?.name === 'QuotaExceededError') throw e;
      db = null;
    }
  }
}
const read = (store, fn) => transact([store], 'readonly', fn);
const write = (stores, fn) => transact(stores, 'readwrite', fn);

let lib, playlists;
try {
  lib = new Map((await read('tracks', s => s.getAll())).map(t => [t.id, t]));
  playlists = await read('playlists', s => s.getAll());
} catch (e) {
  view.innerHTML = '<div class="empty"><h2>Tes chansons ne s’ouvrent pas</h2><p>Ferme complètement Poche puis rouvre-la. Si tu es en navigation privée, ouvre Poche dans un onglet normal.</p></div>';
  throw e;
}

// Listes gardées en mémoire : les retrier à chaque affichage gelait l'appli avec beaucoup de chansons
const { compare } = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
let sorted = null, groups = {};
const changed = () => { sorted = null; groups = {}; };
const tracks = () => (sorted ??= [...lib.values()].sort((a, b) => b.added - a.added || compare(a.id, b.id)));
function grouped(key) {
  if (!groups[key]) {
    const g = groups[key] = new Map();
    for (const t of tracks()) {
      if (!t[key]) continue;
      if (!g.has(t[key])) g.set(t[key], []);
      g.get(t[key]).push(t);
    }
  }
  return groups[key];
}
const names = key => [...grouped(key).keys()];

const saveTrack = t => (lib.has(t.id) ? write(['tracks'], s => s.put(t)) : null);
async function store(track, blob) {
  const t = { ...track, fav: false };
  await write(['tracks', 'files'], (a, b) => { a.put(t); b.put(blob, t.id); });
  lib.set(t.id, t);
  changed();
  navigator.storage?.persist?.();
}
const saveError = e => (e?.name === 'QuotaExceededError'
  ? 'Plus assez de place sur le téléphone. Supprime des titres et réessaie.'
  : 'Ce fichier n’a pas pu être enregistré. Réessaie.');

// Petits réglages et reprise de lecture
const keep = (k, v) => { try { localStorage.setItem(`poche-${k}`, JSON.stringify(v)); } catch { /* sans gravité */ } };
const kept = k => { try { return JSON.parse(localStorage.getItem(`poche-${k}`)); } catch { return null; } };

// Chanson sans pochette : un motif coloré, toujours le même pour un même album
const INKS = [['#d9573f', '#ffd9a0'], ['#2c7a6b', '#f7d774'], ['#f0a7b8', '#8a2f4f'], ['#f4b13e', '#234372'], ['#6d5bb0', '#ffc9b5'], ['#7db7dd', '#1d3b66']];
const SHAPES = [
  '<circle cx="50" cy="104" r="62"/><circle cx="50" cy="26" r="13"/>',
  '<path d="M0 0h50a50 50 0 0 1 0 100H0z"/>',
  '<path d="M0 78q25-30 50 0t50 0v22H0zM0 44q25-30 50 0t50 0v14q-25 30-50 0t-50 0z"/>',
  '<path d="M0 100 100 0v44L44 100zM0 56 56 0H20L0 20z"/>',
  '<path fill-rule="evenodd" d="M50 8a42 42 0 1 0 0 84 42 42 0 0 0 0-84zm0 27a15 15 0 1 1 0 30 15 15 0 0 1 0-30z"/>',
];
function motif(t) {
  let h = 7;
  for (const c of t.album || t.id) h = (h * 31 + c.codePointAt(0)) >>> 0;
  const [back, front] = INKS[h % INKS.length];
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 100 100"><path fill="${back}" d="M0 0h100v100H0z"/><g fill="${front}">${SHAPES[(h >>> 8) % SHAPES.length]}</g></svg>`)}`;
}
const coverUrls = new Map();
function cover(t) {
  if (typeof t.cover === 'string' && t.cover) return t.cover;
  if (!coverUrls.has(t.id)) coverUrls.set(t.id, t.cover ? URL.createObjectURL(t.cover) : motif(t));
  return coverUrls.get(t.id);
}
const img = src => `<img class="cover" src="${esc(src)}" alt="" loading="lazy" draggable="false">`;
// Quatre pochettes différentes ou plus : une mosaïque, sinon la première
function art(items) {
  const seen = new Map();
  for (const t of items) if (seen.size < 4 && !seen.has(t.album || t.id)) seen.set(t.album || t.id, t);
  if (seen.size < 4) return items.length ? img(cover(items.find(t => t.cover) || items[0])) : tileArt('', 'note');
  return `<span class="tile-art mosaic">${[...seen.values()].map(t => img(cover(t))).join('')}</span>`;
}

// Couleur dominante de la pochette, assez sombre pour garder le texte blanc lisible
const colours = new Map();
async function colourOf(t) {
  if (colours.has(t.id)) return colours.get(t.id);
  let colour = '#3a3a3a'; // pochette protégée ou illisible
  try {
    const im = new Image();
    im.src = cover(t);
    await im.decode();
    const c = document.createElement('canvas'), n = c.width = c.height = 24, g = c.getContext('2d');
    g.drawImage(im, 0, 0, n, n);
    const px = g.getImageData(0, 0, n, n).data, bins = Array.from({ length: 12 }, () => [0, 0, 0]);
    let grey = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [r, v, b] = [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255], max = Math.max(r, v, b), d = max - Math.min(r, v, b);
      grey += 0.12;
      if (d < 0.08) continue;
      const hue = 60 * (max === r ? ((v - b) / d + 6) % 6 : max === v ? (b - r) / d + 2 : (r - v) / d + 4), bin = bins[Math.floor(hue / 30) % 12];
      bin[0] += d; bin[1] += d * hue; bin[2] += d * d / max;
    }
    const best = bins.reduce((a, b) => (b[0] > a[0] ? b : a));
    const hue = best[0] ? best[1] / best[0] : 215, sat = best[0] < grey / 2 ? 8 : Math.round(44 + 24 * Math.min(1, best[2] / best[0]));
    colour = `hsl(${Math.round(hue)} ${sat}% 28%)`;
  } catch { /* on garde le gris */ }
  colours.set(t.id, colour);
  return colour;
}

/* ---------- Import de fichiers ---------- */

const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac' };
let importing = false;

// Une pochette d'album pèse parfois plusieurs Mo : 700 px suffisent, et l'iPhone garde sa mémoire.
async function shrink(blob) {
  if (!blob) return null;
  const im = new Image(), url = im.src = URL.createObjectURL(blob);
  try {
    await im.decode();
    const k = 700 / Math.max(im.naturalWidth, im.naturalHeight);
    if (k >= 1 && blob.size < 3e5) return blob;
    const c = document.createElement('canvas');
    c.width = Math.round(im.naturalWidth * Math.min(1, k));
    c.height = Math.round(im.naturalHeight * Math.min(1, k));
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return await new Promise(ok => { c.toBlob(b => ok(b || blob), 'image/jpeg', 0.88); });
  } catch {
    return null; // image abîmée : le motif prendra sa place
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function importFiles(files) {
  if (importing) return toast('Un import est déjà en cours. Attends qu’il se termine.');
  importing = true;
  const awake = await navigator.wakeLock?.request('screen').catch(() => null); // l'écran reste allumé pendant l'import
  let ok = 0, known = 0, bad = 0, failure = '';
  const added = Date.now(); // même date pour tout l'import : l'ordre des pistes est gardé
  for (const [i, f] of files.entries()) {
    const ext = f.name.split('.').pop().toLowerCase(), id = `import:${f.name}:${f.size}`;
    if (!TYPES[ext] || !f.size) { bad++; continue; }
    if (lib.has(id)) { known++; continue; }
    if (files.length > 1) toast(`Import de ${i + 1} sur ${files.length}`);
    try {
      const tags = await readTags(f), guess = fromName(f.name);
      await store({
        id, title: tags.title || guess.title || 'Sans titre', artist: tags.artist || (!tags.title && guess.artist) || 'Artiste inconnu',
        album: tags.album || '', no: tags.no, lyrics: tags.lyrics || '', cover: await shrink(tags.cover), added,
      }, new Blob([await f.arrayBuffer()], { type: TYPES[ext] }));
      ok++;
    } catch (e) {
      console.error(e);
      if (e?.name === 'QuotaExceededError') { failure = saveError(e); break; }
      bad++;
    }
  }
  importing = false;
  awake?.release();
  const msg = [];
  if (ok) msg.push(`${ok} titre${ok > 1 ? 's' : ''} dans ta poche.`);
  if (known) msg.push(`${known} déjà présent${known > 1 ? 's' : ''}.`);
  if (bad) msg.push(`${bad} fichier${bad > 1 ? 's' : ''} non lisible${bad > 1 ? 's' : ''} (formats acceptés : MP3, M4A, AAC, WAV, FLAC).`);
  if (failure) msg.push(failure);
  if (msg.length) toast(msg.join(' '));
  render();
}

/* ---------- Lecture ---------- */

let base = [], queue = [], pos = -1, shuffle = false, repeat = 'off', ticket = 0, unlocked = false;
const AHEAD = 20, urls = new Map(); // chansons autour de celle qui passe, déjà prêtes : écran éteint, iOS peut bloquer la lecture du stockage
let preparing = '', wanted = false, movedAt = 0, stuck = false, tries = 0; // wanted : la musique doit jouer ; movedAt : dernier déplacement ou changement de chanson
let resumeAt = 0, lastLength = 0, fails = 0, counted = 0, lastSave = 0, seeking = false;
let lastAt = 0; // dernière position connue, pour repérer la fin d'une chanson
let scrub = null; // doigt posé sur la barre de lecture
let sleep = null; // minuteur : heure d'arrêt, ou 'end' pour la fin de la chanson
const current = () => queue[pos];
const length = () => (Number.isFinite(audio.duration) && audio.duration) || lastLength;
const now = () => resumeAt || audio.currentTime;
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const silent = () => audio.src === SILENCE;

function mix(list, start) {
  const rest = list.filter((_, i) => i !== start);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [list[start], ...rest];
}
const saveQueue = () => keep('queue', current() ? { base: base.map(t => t.id), queue: queue.map(t => t.id), pos, shuffle, repeat } : null);
const saveTime = () => { if (current() && !silent()) keep('time', { id: current().id, at: now(), length: length() }); };

function playList(list, i) {
  if (!list.length) return;
  base = list.slice();
  queue = shuffle ? mix(base, i) : base.slice();
  pos = shuffle ? 0 : i;
  fails = 0;
  return load();
}
function nextPos() {
  if (pos + 1 < queue.length) return pos + 1;
  return repeat === 'all' && queue.length ? 0 : -1;
}
async function prepareNext() {
  const ids = new Set(queue.slice(Math.max(0, pos - 2), pos + 1 + AHEAD).map(t => t.id));
  if (repeat === 'all') for (const t of queue.slice(0, Math.max(0, pos + 1 + AHEAD - queue.length))) ids.add(t.id);
  for (const [id, url] of urls) if (!ids.has(id)) { URL.revokeObjectURL(url); urls.delete(id); }
  const missing = [...ids].filter(id => !urls.has(id)), key = missing.join();
  if (!key || key === preparing) return;
  preparing = key;
  let got = [];
  await read('files', s => { got = missing.map(id => s.get(id)); }).catch(() => { got = []; });
  if (key !== preparing) return; // la file a changé entre-temps
  preparing = '';
  got.forEach((g, i) => { if (!urls.has(missing[i])) urls.set(missing[i], g.result ? URL.createObjectURL(g.result) : ''); });
}
async function load(play = true, at = 0) {
  const t = current(), mine = ++ticket;
  let src = urls.get(t.id);
  note(`titre ${pos + 1}/${queue.length}${src ? '' : ', pas prêt'}`);
  if (!src) {
    // iOS n'autorise la lecture que pendant l'appui : on débloque le lecteur avant d'attendre le fichier.
    if (play && !unlocked) { audio.src = SILENCE; audio.play().catch(() => {}); }
    const blob = await read('files', s => s.get(t.id)).catch(e => { console.error(e); return null; });
    if (mine !== ticket) return;
    if (!blob) return broken(play);
    src = URL.createObjectURL(blob);
    if (urls.get(t.id)) URL.revokeObjectURL(urls.get(t.id));
    urls.set(t.id, src);
  }
  resumeAt = at;
  if (!at) { lastLength = 0; progress(0); }
  lastAt = 0;
  movedAt = Date.now();
  tries = 0;
  if (play && !silent()) audio.pause(); // une pause garde le son de l'appli ouvert, une vraie fin le ferme
  audio.src = src;
  syncLoop();
  if (play) {
    start();
    t.played = Date.now();
    saveTrack(t)?.catch(e => console.warn(e));
  }
  showTrack();
  prepareNext();
  saveQueue();
  if (play) saveTime();
}
// Écran verrouillé, iOS ferme le son de l'appli dès qu'une chanson se termine, et la suivante reste muette.
// La chanson est donc lue en boucle : quand elle repart à zéro, on enchaîne sans qu'elle se soit jamais terminée.
const syncLoop = () => { audio.loop = sleep !== 'end' && (repeat === 'one' || nextPos() >= 0); };
const goTo = at => { lastAt = at; movedAt = Date.now(); audio.currentTime = at; }; // déplacement voulu, à ne pas prendre pour une fin
function looped(e) {
  if (silent() || !current()) return;
  const from = lastAt, at = lastAt = audio.currentTime;
  if (!audio.loop || at > 1.5) return;
  // Retour au début que personne n'a demandé, même si la position n'était plus suivie (écran éteint)
  const alone = e?.type === 'seeking' && Date.now() - movedAt > 2000;
  if (!alone && from - at < Math.min(2, (audio.duration || 4) / 2)) return;
  movedAt = Date.now();
  note('fin de chanson');
  if (repeat === 'one' || queue[nextPos()] === current()) counted = 0; else skip(1, true);
}
audio.onseeking = looped;
const start = () => {
  if (typeof sleep === 'number' && Date.now() >= sleep) { sleep = null; syncFull(); } // minuteur dépassé pendant une pause
  wanted = true;
  const mine = ticket;
  return audio.play().catch(e => {
    if (mine !== ticket || !wanted) return;
    note(`lecture refusée : ${e.name}`);
    if (document.hidden) return rescue();
    if (e.name === 'NotAllowedError') toast('Appuie sur lecture pour démarrer.');
  });
};
const rest = () => { wanted = stuck = false; audio.pause(); }; // pause voulue
// Écran éteint, iOS refuse parfois de lancer la chanson suivante : on insiste, puis on reprend au retour dans l'appli
function rescue() {
  stuck = true;
  const mine = ticket;
  if (tries++ < 8) setTimeout(() => { if (mine === ticket && wanted && audio.paused) start(); }, 400 * tries);
}
document.addEventListener('visibilitychange', () => {
  if (current() && (wanted || !document.hidden)) note(document.hidden ? 'appli quittée ou écran éteint' : `retour dans l’appli, ${audio.paused ? 'en pause' : 'musique en cours'}`);
  if (!document.hidden && stuck && wanted && audio.paused) { tries = 0; start(); }
});

// Petit journal de lecture, gardé sur le téléphone : sert à comprendre un arrêt écran éteint
let journal = kept('journal');
if (!Array.isArray(journal)) journal = [];
function note(text) {
  journal = [...journal.slice(-79), `${new Date().toLocaleTimeString('fr')} ${document.hidden ? '●' : '○'} ${text}`];
  keep('journal', journal);
}

// Fichier abîmé ou disparu : la musique continue avec la suivante
function broken(play = true) {
  const t = current();
  fails++;
  if (nextPos() < 0 || fails >= queue.length) {
    rest(); // sinon la chanson d'avant continue sous le mauvais titre
    audio.removeAttribute('src');
    showTrack();
    return toast(`« ${t.title} » ne peut pas être lu. Supprime ce titre puis réimporte-le.`);
  }
  toast(`« ${t.title} » ne peut pas être lu. Je passe à la suivante.`);
  skip(1, true, play);
}
function skip(dir, auto = false, play = true) {
  if (!current()) return;
  if (dir < 0) {
    if (audio.currentTime > 3 || pos === 0) { resumeAt = 0; goTo(0); return; }
    pos--;
  } else {
    let n = nextPos();
    if (n < 0 && !auto && queue.length > 1) n = 0; // au bout de la liste, « suivant » reprend au début
    if (n < 0) return;
    pos = n;
  }
  load(play);
}
function stop() {
  ticket++;
  base = queue = [];
  pos = -1;
  rest();
  audio.removeAttribute('src');
  mini.hidden = true;
  if (full.open) closeFull();
  saveQueue();
}
// Retire une chanson de la file ; si elle passait, la suivante prend sa place
function unqueue(id) {
  const i = queue.findIndex(t => t.id === id), playing = !audio.paused, wasCurrent = i === pos;
  if (i < 0) return;
  base = base.filter(t => t.id !== id);
  queue = queue.filter(t => t.id !== id);
  if (i < pos) pos--;
  if (!wasCurrent) { prepareNext(); saveQueue(); return; }
  if (!queue.length) return stop();
  pos %= queue.length;
  load(playing);
}
const toggle = () => { if (!current()) return; if (audio.error || !audio.src) load(); else if (audio.paused) start(); else rest(); };

audio.onended = () => {
  if (silent()) return;
  note('fin réelle');
  if (nextPos() < 0 || sleep === 'end') wanted = false;
  if (sleep === 'end') { sleep = null; syncFull(); return; }
  if (repeat === 'one' || (repeat === 'all' && queue.length === 1)) { counted = 0; goTo(0); start(); } else skip(1, true);
};
audio.onerror = () => { if (current() && !silent() && audio.hasAttribute('src')) { note(`fichier illisible (${audio.error?.code})`); URL.revokeObjectURL(urls.get(current().id)); urls.delete(current().id); broken(); } };
audio.onplaying = () => { unlocked = true; if (!silent()) { fails = 0; stuck = false; lockScreen(); } };
audio.onplay = audio.onpause = () => {
  const playing = !audio.paused;
  document.body.classList.toggle('is-playing', playing);
  for (const b of document.querySelectorAll('[data-act=toggle]')) {
    b.innerHTML = icon(playing ? 'pause' : 'play');
    b.setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  if (!playing) saveTime();
  if (!playing && wanted && !audio.ended && !silent()) { // pause que personne n'a demandée : appel, autre appli, ou chanson suivante bloquée
    note('pause imposée par le téléphone');
    if (document.hidden && Date.now() - movedAt < 5000) rescue();
  }
  keepLit();
};
audio.onloadedmetadata = () => {
  if (silent() || !resumeAt) return;
  goTo(resumeAt);
  resumeAt = 0;
};
const progress = x => document.documentElement.style.setProperty('--p', `${(x * 100).toFixed(2)}%`);
function showTime() {
  const s = $('#seek'), d = length(), at = now();
  if (!d || seeking) return;
  progress(at / d);
  if (!s) return;
  s.max = d;
  s.value = at;
  s.setAttribute('aria-valuetext', time(at));
  $('#t0').textContent = time(at);
  $('#t1').textContent = time(d);
}
audio.ontimeupdate = audio.ondurationchange = () => {
  looped();
  if (silent() || !current()) return;
  syncLoop();
  showTime();
  followLyrics();
  const d = audio.duration, at = audio.currentTime;
  if (!Number.isFinite(d) || !d) return;
  if (d - at < 20) prepareNext(); // au cas où la suivante n'est pas encore prête
  if (Math.abs(at - lastSave) > 5) { lastSave = at; saveTime(); }
  if (counted !== ticket && at > Math.min(30, d / 2)) { // écoutée pour de bon
    counted = ticket;
    current().plays = (current().plays || 0) + 1;
    saveTrack(current())?.catch(e => console.warn(e));
  }
  if (typeof sleep === 'number' && Date.now() >= sleep) {
    sleep = null;
    rest();
    syncFull();
  }
  try { navigator.mediaSession?.setPositionState({ duration: d, position: Math.min(at, d) }); } catch { /* durée pas encore connue */ }
};
// Rebranché à chaque lecture : iOS oublie les boutons déclarés avant que le son démarre
function lockScreen() {
  if (!('mediaSession' in navigator)) return;
  const on = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* bouton inconnu de ce téléphone */ } };
  on('play', () => { if (current()) start(); });
  on('pause', rest);
  on('nexttrack', () => skip(1));
  on('previoustrack', () => skip(-1));
  on('seekto', e => goTo(e.seekTime));
  on('seekbackward', null);
  on('seekforward', null);
}
lockScreen();
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* ancien iPhone */ }

/* ---------- Écrans ---------- */

let tab = 'home', detail = null, filter = '', chip = '', sort = kept('sort') || 'recent';
let shown = []; // titres affichés, dans l'ordre
const plain = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const count = n => `${n} chanson${n > 1 ? 's' : ''}`;

const toggleBtn = cls => `<button class="icon ${cls}" data-act="toggle" aria-label="${audio.paused ? 'Lecture' : 'Pause'}">${icon(audio.paused ? 'play' : 'pause')}</button>`;
const empty = (title, text, btn = '') => `<div class="empty"><h2>${title}</h2><p>${text}</p>${btn && `<div class="btns">${btn}</div>`}</div>`;
const bars = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>';
const row = (t, i) => `<li data-track="${esc(t.id)}" class="${current()?.id === t.id ? 'playing' : ''}">
    <button class="main" data-act="play" data-i="${i}">${img(cover(t))}
      <span class="txt"><strong class="cut">${bars}${esc(t.title)}</strong><span class="sub cut">${esc(t.artist)}</span></span></button>
    <button class="icon end" data-act="menu" data-id="${esc(t.id)}" aria-label="Options pour ${esc(t.title)}">${icon('more')}</button></li>`;
const rows = () => `<ul class="rows">${shown.map(row).join('')}</ul>`;

// Une page = { kind, id, name, sub, items, art }
const tileArt = (cls, ic) => `<span class="tile-art ${cls}">${icon(ic)}</span>`;
const SORTS = { recent: ['Récentes', null], title: ['Titre', (a, b) => compare(a.title, b.title)], artist: ['Artiste', (a, b) => compare(a.artist, b.artist) || compare(a.title, b.title)] };
const PAGES = {
  all: () => ({ name: 'Toutes les chansons', sub: 'Collection', items: tracks(), art: tileArt('all', 'note') }),
  fav: () => ({ name: 'Favoris', sub: 'Collection', items: tracks().filter(t => t.fav), art: tileArt('fav', 'heart') }),
  list: id => {
    const p = playlists.find(x => x.id === id);
    if (!p) return null;
    const items = p.ids.map(x => lib.get(x)).filter(Boolean);
    return { name: p.name, sub: 'Playlist', items, art: art(items) };
  },
  album: id => {
    const items = grouped('album').get(id)?.slice().sort((a, b) => (a.no || 1e9) - (b.no || 1e9));
    return items ? { name: id, sub: `Album • ${items.some(t => t.artist !== items[0].artist) ? 'Artistes variés' : items[0].artist}`, items, art: img(cover(items.find(t => t.cover) || items[0])) } : null;
  },
  artist: id => {
    const items = grouped('artist').get(id);
    return items ? { name: id, sub: 'Artiste', items, art: `<span class="round">${img(cover(items.find(t => t.cover) || items[0]))}</span>` } : null;
  },
};
const page = (kind, id = '') => { const p = PAGES[kind](id); return p && { ...p, kind, id }; };
const open = p => `data-act="open" data-kind="${p.kind}" data-id="${esc(p.id)}"`;

// Sur iPhone, Safari et l'appli installée ne partagent pas leurs chansons : autant le dire avant l'import
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const install = () => (ios && !installed ? `<div class="note"><h2>Installe Poche d’abord</h2>
  <p>Dans Safari, touche Partager, puis « Sur l’écran d’accueil ». Ouvre ensuite Poche avec son icône : les chansons importées ici, dans Safari, ne passent pas dans l’appli.</p></div>` : '');
const welcome = () => `<h1>${greeting()}</h1>${install()}${empty('Ajoute ta première chanson', 'Tes chansons restent sur ton téléphone et s’écoutent sans connexion.',
  `<button class="btn green" data-act="import">${icon('plus')}Importer des chansons</button>`)}
  <div class="empty"><h2>Comment faire</h2>
  <ol><li>Achète ou récupère ta chanson en MP3 ou M4A. Dans Safari, elle arrive dans Fichiers, dossier Téléchargements.</li>
  <li>Si c’est un fichier ZIP, touche-le dans Fichiers pour l’ouvrir.</li>
  <li>Reviens ici, touche Importer et choisis une ou plusieurs chansons.</li></ol></div>`;
function greeting() {
  const h = new Date().getHours();
  return h >= 5 && h < 18 ? 'Bonjour' : 'Bonsoir';
}
const shelf = (title, cards) => (cards.length ? `<section class="shelf"><h2>${title}</h2><div>${cards.join('')}</div></section>` : '');
const songCard = t => `<button data-act="playone" data-id="${esc(t.id)}">${img(cover(t))}<strong class="cut">${esc(t.title)}</strong><span class="sub cut">${esc(t.artist)}</span></button>`;
const pageCard = p => `<button ${open(p)} class="${p.kind === 'artist' ? 'card-round' : ''}">${p.art}<strong class="cut">${esc(p.name)}</strong><span class="sub cut">${esc(p.sub.replace('Album • ', ''))}</span></button>`;

function renderHome() {
  if (!lib.size) return welcome();
  const albums = names('album').slice(0, 12).map(a => page('album', a));
  const quick = [page('all'), page('fav'), ...playlists.map(p => page('list', p.id)), ...albums].slice(0, 6);
  const heard = tracks().filter(t => t.played).sort((a, b) => b.played - a.played).slice(0, 10);
  const loved = tracks().filter(t => t.plays > 1).sort((a, b) => b.plays - a.plays).slice(0, 10);
  return `<div class="head"><h1>${greeting()}</h1><button class="btn small" data-act="mixall">${icon('shuffle')}Tout mélanger</button></div>${install()}
    <div class="quick">${quick.map(p => `<button ${open(p)}>${p.art}<strong>${esc(p.name)}</strong></button>`).join('')}</div>
    ${shelf('Écoutés récemment', heard.map(songCard))}
    ${loved.length > 2 ? shelf('Tes plus écoutés', loved.map(songCard)) : ''}
    ${shelf('Ajoutés récemment', tracks().slice(0, 10).map(songCard))}
    ${shelf('Tes albums', albums.map(pageCard))}
    ${shelf('Tes artistes', names('artist').slice(0, 12).map(a => pageCard(page('artist', a))))}`;
}

const pageRows = items => `<ul class="rows big">${items.map(p => `<li><button class="main ${p.kind === 'artist' ? 'round' : ''}" ${open(p)}>${p.art}
      <span class="txt"><strong class="cut">${esc(p.name)}</strong><span class="sub cut">${esc(p.sub)}${p.kind === 'artist' ? '' : ` • ${count(p.items.length)}`}</span></span></button></li>`).join('')}</ul>`;

const HUES = ['#d1105a', '#1d7a4c', '#6a3df0', '#c2410c', '#1e4fb8', '#8b2f8f', '#0f766e', '#9a5b13'];
function results() {
  const words = plain(filter).split(/\s+/).filter(Boolean);
  if (!words.length) {
    const artists = names('artist').sort(compare);
    return artists.length ? `<h2>Parcourir tes artistes</h2><div class="browse">${artists.map((a, i) => {
      const p = page('artist', a);
      return `<button ${open(p)} style="background:${HUES[i % HUES.length]}"><strong>${esc(a)}</strong>${img(cover(p.items.find(t => t.cover) || p.items[0]))}</button>`;
    }).join('')}</div>` : empty('Rien à chercher pour l’instant', 'Importe des chansons pour les retrouver ici.');
  }
  const has = s => { const p = plain(s); return words.every(w => p.includes(w)); };
  const pages = [
    ...names('artist').filter(has).slice(0, 3).map(a => page('artist', a)),
    ...names('album').filter(has).slice(0, 3).map(a => page('album', a)),
    ...playlists.filter(p => has(p.name)).slice(0, 3).map(p => page('list', p.id)),
  ];
  shown = tracks().filter(t => has(`${t.title} ${t.artist} ${t.album}`));
  if (!shown.length && !pages.length) return empty('Aucun résultat', 'Vérifie l’orthographe ou cherche un autre mot.');
  return `${pages.length ? pageRows(pages) : ''}${shown.length ? `<h2 class="gap">Chansons</h2>${rows()}` : ''}`;
}
const renderSearch = () => `<div class="head"><h1>Rechercher</h1></div>
  <div class="search">${icon('search')}<input type="search" id="filter" value="${esc(filter)}" placeholder="Titre, artiste, album, playlist" aria-label="Chercher dans mes chansons" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
  <div id="results">${results()}</div>`;

const chipRow = (act, label, all, on) => `<div class="chips" role="group" aria-label="${label}">${all.map(([v, n]) => `<button data-act="${act}" data-v="${v}" aria-pressed="${v === on}">${n}</button>`).join('')}</div>`;
function renderLibrary() {
  const lists = () => [page('fav'), ...playlists.map(p => page('list', p.id))];
  const albums = () => names('album').sort(compare).map(a => page('album', a)), artists = () => names('artist').sort(compare).map(a => page('artist', a));
  const items = { list: lists, album: albums, artist: artists }[chip]?.() || [page('all'), ...lists(), ...albums(), ...artists()];
  navigator.storage?.estimate?.().then(({ usage }) => {
    const s = $('#space');
    if (s && usage) s.textContent = `${count(lib.size)}, ${usage < 1e9 ? `${Math.ceil(usage / 1e6)} Mo` : `${(usage / 1e9).toFixed(1).replace('.', ',')} Go`} sur ton téléphone`;
  }).catch(() => {});
  return `<div class="head"><h1>Bibliothèque</h1><button class="icon end" data-act="newlist" aria-label="Créer une playlist">${icon('plus')}</button></div>
    ${chipRow('chip', 'Filtrer', [['list', 'Playlists'], ['album', 'Albums'], ['artist', 'Artistes']], chip)}
    ${items.length ? pageRows(items) : empty('Rien ici pour l’instant', 'Importe des chansons pour remplir ta bibliothèque.')}
    <p id="space" class="sub"></p>
    ${lib.size ? '<button class="btn small journal-btn" data-act="journal">Journal de lecture</button>' : ''}`;
}

function renderDetail(p) {
  const by = p.kind === 'all' && SORTS[sort]?.[1];
  shown = by ? p.items.slice().sort(by) : p.items;
  const first = p.items.find(t => t.cover) || p.items[0];
  const none = p.kind === 'fav' ? empty('Aucun favori', 'Touche le cœur pendant la lecture d’une chanson pour la retrouver ici.')
    : p.kind === 'all' ? empty('Aucune chanson', 'Importe des chansons pour les écouter ici.', `<button class="btn green" data-act="import">${icon('plus')}Importer des chansons</button>`)
      : empty('Playlist vide', 'Choisis les chansons que tu veux y mettre.', `<button class="btn green" data-act="many">${icon('plus')}Ajouter des chansons</button>`);
  const fixed = { all: '#0f6a3b', fav: '#4a35b0' }[p.kind];
  const paint = c => document.documentElement.style.setProperty('--head', c);
  paint(fixed || colours.get(first?.id) || '#3a3a3a');
  if (!fixed && first && !colours.has(first.id)) colourOf(first).then(c => { if (detail?.kind === p.kind && detail.id === p.id) paint(c); });
  return `<div class="topbar"><button class="icon start" data-act="back" aria-label="Retour">${icon('back')}</button><strong class="cut" aria-hidden="true">${esc(p.name)}</strong></div>
    <div class="hero">${p.art}
      <h1>${esc(p.name)}</h1><p class="sub">${esc(p.sub)} • ${count(p.items.length)}</p>
      <div class="bar">${p.kind === 'list' ? `<button class="icon start" data-act="many" aria-label="Ajouter des chansons">${icon('plus')}</button><button class="icon" data-act="renamelist" aria-label="Renommer la playlist">${icon('edit')}</button><button class="icon" data-act="droplist" aria-label="Supprimer la playlist">${icon('trash')}</button>` : ''}
        ${shown.length ? `<button class="icon ${p.kind === 'list' ? '' : 'start'}" data-act="shuffleall" aria-label="Lecture aléatoire">${icon('shuffle')}</button><button class="play" data-act="playall" aria-label="Tout lire">${icon('play')}</button>` : ''}</div></div>
    ${p.kind === 'all' && shown.length > 1 ? chipRow('sort', 'Trier', Object.entries(SORTS).map(([v, [n]]) => [v, n]), sort) : ''}
    ${shown.length ? rows() : none}`;
}
const onScroll = () => document.body.classList.toggle('scrolled', scrollY > (detail ? 280 : 8));
function render() {
  const p = detail && page(detail.kind, detail.id);
  if (!p) detail = null;
  // Recherche déjà affichée : on ne touche pas au champ, sinon le clavier se ferme
  if (!p && tab === 'search' && $('#filter')) { $('#results').innerHTML = results(); return; }
  const held = view.contains(document.activeElement) && document.activeElement.dataset;
  view.innerHTML = p ? renderDetail(p) : { home: renderHome, search: renderSearch, library: renderLibrary }[tab]();
  document.body.dataset.page = p ? 'detail' : tab;
  // Le bouton touché garde le focus (clavier, VoiceOver)
  if (held?.act) view.querySelector(Object.entries(held).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join(''))?.focus({ preventScroll: true });
  for (const b of document.querySelectorAll('nav [data-act=tab]')) {
    if (b.dataset.v === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  onScroll();
}

function showTrack() {
  const t = current();
  seeking = false;
  scrub = null;
  mini.hidden = false;
  mini.innerHTML = `<button class="open" data-act="full" aria-label="Ouvrir le lecteur : ${esc(t.title)}">${img(cover(t))}
    <span class="txt"><strong class="cut">${esc(t.title)}</strong><span class="sub cut">${esc(t.artist)}</span></span></button>${toggleBtn('')}
    <button class="icon" data-act="next" aria-label="Titre suivant">${icon('next')}</button><div class="seam"></div>`;
  colourOf(t).then(c => { if (t === current()) document.documentElement.style.setProperty('--tint', c); });
  if (full.open) renderFull();
  for (const li of document.querySelectorAll('[data-track]')) li.classList.toggle('playing', li.dataset.track === t.id);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: t.album, artwork: [{ src: new URL(t.cover ? cover(t) : 'icon-512.png', location.href).href, sizes: '512x512' }],
    });
  }
}
function renderFull() {
  const t = current();
  full.innerHTML = `<div class="glow" aria-hidden="true"><img src="${esc(cover(t))}" alt=""></div>
    <div class="top"><button class="icon" data-act="closefull" aria-label="Fermer le lecteur">${icon('close')}</button><p class="cut">${esc(t.album || 'Lecture en cours')}</p>
      <button class="icon" data-act="menu" data-id="${esc(t.id)}" aria-label="Options">${icon('more')}</button></div>
    <div class="art">${img(cover(t))}</div>
    <div class="lyrics" tabindex="-1"></div>
    <div class="in">
      <div class="title"><div><h2 class="cut">${esc(t.title)}</h2><p class="cut">${esc(t.artist)}</p></div>
        <button class="icon end" data-act="fav" data-id="${esc(t.id)}" aria-label="Favori">${icon('heart')}</button></div>
      <div class="seekbar"><div class="seam"></div><input id="seek" type="range" min="0" max="${length() || 1}" step="any" value="${now()}" aria-label="Position dans le titre"></div>
      <div class="times"><span id="t0">${time(now())}</span><span id="t1">${time(length() || NaN)}</span></div>
      <div class="ctrl">
        <button class="icon" data-act="shuffle" aria-label="Lecture aléatoire">${icon('shuffle')}</button>
        <button class="icon skip" data-act="prev" aria-label="Titre précédent">${icon('prev')}</button>
        ${toggleBtn('big')}
        <button class="icon skip" data-act="next" aria-label="Titre suivant">${icon('next')}</button>
        <button class="icon" data-act="repeat">${icon('repeat')}<sup>1</sup></button>
      </div>
      <div class="extra"><button class="icon" data-act="sleep" aria-label="Minuteur de sommeil">${icon('moon')}</button>
        <button class="icon" data-act="lyrics" aria-label="Paroles">${icon('words')}</button>
        <button class="icon" data-act="queue" aria-label="À suivre">${icon('list')}</button></div></div>`;
  syncFull();
  lines = [];
  if (reading && !document.hidden) showLyrics();
}

/* ---------- Paroles ---------- */

let reading = false, lines = [], line = -1, handled = 0, lamp = null; // handled : dernier défilement à la main
async function showLyrics(state = '') {
  const t = current();
  if (t.lyrics === undefined) { // importée avant l'arrivée des paroles : elles sont peut-être dans le fichier
    const blob = await read('files', s => s.get(t.id)).catch(() => null);
    if (blob) {
      t.lyrics ??= (await readTags(blob)).lyrics || '';
      saveTrack(t)?.catch(e => console.warn(e));
    }
  }
  const box = full.querySelector('.lyrics');
  if (t !== current() || !reading || !box) return;
  lines = parseLyrics(t.lyrics || '');
  line = -1;
  handled = 0;
  const id = `data-id="${esc(t.id)}"`, paste = text => `<button class="btn small" data-act="writelyrics" ${id}>${icon('edit')}${text}</button>`;
  if (!lines.length) {
    const say = {
      '': ['Pas encore de paroles', 'La recherche envoie le titre et l’artiste au site LRCLIB. Les paroles trouvées restent ensuite sur ton téléphone.'],
      wait: ['Recherche des paroles…', ''],
      none: ['Paroles introuvables', 'Vérifie le titre et l’artiste dans « Modifier les infos », ou colle les paroles toi-même.'],
      off: ['Recherche impossible', 'Vérifie ta connexion internet, puis réessaie.'],
      busy: ['LRCLIB ne répond pas', 'Trop de recherches ou site en panne. Attends une minute, puis réessaie.'],
    }[state];
    box.innerHTML = `<div class="nolyrics" role="status"><h3>${say[0]}</h3><p>${say[1]}</p>${state === 'wait' ? '' : `<button class="btn" data-act="findlyrics" ${id}>${icon('search')}${state ? 'Réessayer' : 'Chercher les paroles'}</button>${paste('Coller les paroles')}`}</div>`;
    return;
  }
  const synced = lines[0].at !== null;
  box.classList.toggle('synced', synced);
  box.innerHTML = lines.map((l, i) => (synced ? `<button class="line" data-act="line" data-i="${i}">${esc(l.text) || '♪'}</button>` : `<p class="line">${esc(l.text) || '&nbsp;'}</p>`)).join('') + paste('Modifier les paroles');
  box.scrollTop = 0;
  followLyrics();
}
function followLyrics() {
  if (!reading || document.hidden || !full.open || !lines.length || lines[0].at === null) return;
  const i = lineAt(lines, now() + 0.2), box = full.querySelector('.lyrics');
  if (i === line) return;
  const all = box.querySelectorAll('.line');
  all[line]?.removeAttribute('aria-current');
  all[i]?.setAttribute('aria-current', 'true');
  line = i;
  if (Date.now() - handled < 4000) return; // tu fais défiler toi-même : on te laisse lire
  const to = all[Math.max(0, i)];
  box.scrollTo({ top: to.offsetTop - box.clientHeight * 0.35, behavior: calm.matches ? 'auto' : 'smooth' });
}
for (const type of ['touchstart', 'touchmove', 'touchend', 'wheel']) full.addEventListener(type, e => { if (e.target.closest('.lyrics')) handled = Date.now(); }, { passive: true });
// L'écran reste allumé pendant que tu lis
async function keepLit() {
  const on = () => reading && full.open && !audio.paused && !document.hidden;
  if (!on()) { lamp?.release?.(); lamp = null; return; }
  if (lamp || !navigator.wakeLock) return;
  lamp = {};
  const got = lamp = await navigator.wakeLock.request('screen').catch(() => null);
  got?.addEventListener('release', () => { if (lamp === got) lamp = null; });
  if (!on()) keepLit();
}
full.addEventListener('close', keepLit);
document.addEventListener('visibilitychange', () => { keepLit(); if (!document.hidden && reading && full.open && current()) { if (lines.length) followLyrics(); else showLyrics(); } });

// Met les boutons à jour sans redessiner le lecteur (la pochette ne clignote pas)
function syncFull() {
  if (!full.firstChild || !current()) return;
  const b = a => full.querySelector(`[data-act=${a}]`), on = (a, v) => b(a).setAttribute('aria-pressed', v);
  on('shuffle', shuffle);
  on('fav', Boolean(current().fav));
  on('sleep', Boolean(sleep));
  on('lyrics', reading);
  full.classList.toggle('reading', reading);
  on('repeat', repeat !== 'off');
  b('repeat').setAttribute('aria-label', `Répétition : ${{ off: 'désactivée', all: 'toute la liste', one: 'ce titre' }[repeat]}`);
  b('repeat').querySelector('sup').hidden = repeat !== 'one';
}
// La pochette glisse du petit lecteur au grand, et retour
const calm = matchMedia('(prefers-reduced-motion: reduce)');
if (document.startViewTransition) document.documentElement.classList.add('vt');
const morph = change => { if (document.startViewTransition && !calm.matches) document.startViewTransition(change).ready.catch(() => {}); else change(); };
const openFull = () => { if (full.open || !current()) return; renderFull(); full.showModal(); followLyrics(); keepLit(); };
const closeFull = () => { full.close(); full.style.removeProperty('--dy'); };

const closeBtn = `<div class="top"><button class="icon" data-act="closesheet" aria-label="Fermer">${icon('close')}</button></div>`;
function openSheet(html) {
  sheet.innerHTML = closeBtn + html;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
const field = (name, label, value = '', more = '') => `<label class="label">${label}<input class="field" name="${name}" maxlength="120" value="${esc(value)}" autocomplete="off" ${more}></label>`;
const menuItem = (act, ic, text, more = '') => `<li><button data-act="${act}" ${more}>${icon(ic)}<span>${text}</span></button></li>`;
function openMenu(id) {
  const t = lib.get(id);
  const item = (act, ic, text, more = '') => menuItem(act, ic, text, `data-id="${esc(id)}" ${more}`);
  const go = (kind, value, ic, text) => (value && !(detail?.kind === kind && detail.id === value) ? menuItem('open', ic, text, `data-kind="${kind}" data-id="${esc(value)}"`) : '');
  openSheet(`<div class="song">${img(cover(t))}<div><h2>${esc(t.title)}</h2><p class="sub">${esc(t.artist)}</p></div></div><ul class="menu">
    ${item('fav', 'heart', t.fav ? 'Retirer des favoris' : 'Ajouter aux favoris', `aria-pressed="${t.fav}"`)}
    ${t === current() ? '' : item('playnext', 'next', 'Lire juste après')}
    ${item('pick', 'list', 'Ajouter à une playlist')}
    ${detail?.kind === 'list' && playlists.find(p => p.id === detail.id)?.ids.includes(id) ? item('unlist', 'minus', 'Retirer de cette playlist') : ''}
    ${go('album', t.album, 'disc', 'Voir l’album')}
    ${go('artist', t.artist, 'user', 'Voir l’artiste')}
    ${item('info', 'edit', 'Modifier les infos')}
    ${item('remove', 'trash', 'Supprimer du téléphone', 'class="danger"')}</ul>`);
}
function openQueue() {
  const from = pos + 1, next = queue.slice(from, from + 50), more = queue.length - from - next.length;
  openSheet(`<h2>À suivre</h2>${next.length ? `<ul class="rows">${next.map((t, i) => `<li><button class="main" data-act="jump" data-i="${from + i}">${img(cover(t))}
    <span class="txt"><strong class="cut">${esc(t.title)}</strong><span class="sub cut">${esc(t.artist)}</span></span></button>
    <button class="icon end" data-act="unqueue" data-id="${esc(t.id)}" aria-label="Retirer ${esc(t.title)} de la file">${icon('minus')}</button></li>`).join('')}</ul>${more > 0 ? `<p class="sub">et ${count(more)} ensuite</p>` : ''}`
    : `<p class="sub">${repeat === 'all' ? 'La liste reprendra au début.' : 'C’est la dernière chanson. Dans le menu d’un titre, touche « Lire juste après » pour l’ajouter ici.'}</p>`}`);
}
// Cocher plusieurs chansons pour les ajouter d'un coup à la playlist ouverte
function openMany() {
  const p = playlists.find(x => x.id === detail.id), free = tracks().filter(t => !p.ids.includes(t.id));
  if (!free.length) return toast(lib.size ? 'Toutes tes chansons sont déjà dans cette playlist.' : 'Importe d’abord des chansons.');
  openSheet(`<h2>Ajouter des chansons</h2><div class="search">${icon('search')}<input type="search" id="manyfilter" placeholder="Titre, artiste, album" aria-label="Filtrer les chansons" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <form class="many" data-form="many" data-id="${esc(p.id)}"><button type="button" class="btn small" data-act="checkall">Tout cocher</button>
    <ul class="rows">${free.map(t => `<li data-find="${esc(plain(`${t.title} ${t.artist} ${t.album}`))}"><label class="main">${img(cover(t))}<span class="txt"><strong class="cut">${esc(t.title)}</strong><span class="sub cut">${esc(t.artist)}</span></span><input type="checkbox" value="${esc(t.id)}"></label></li>`).join('')}</ul>
    <p class="sub none" hidden>Aucune chanson trouvée.</p>
    <div class="foot"><button class="btn green"></button></div></form>`);
  syncMany();
}
const manyBoxes = () => [...sheet.querySelectorAll('.many li:not([hidden]) input')];
function syncMany() {
  const n = sheet.querySelectorAll('.many :checked').length, seen = manyBoxes(), go = sheet.querySelector('.foot .btn'), all = sheet.querySelector('[data-act=checkall]');
  go.disabled = !n;
  go.textContent = n ? `Ajouter ${count(n)}` : 'Coche des chansons';
  all.hidden = !seen.length;
  all.textContent = seen.length && seen.every(b => b.checked) ? 'Tout décocher' : 'Tout cocher';
  sheet.querySelector('.none').hidden = seen.length > 0;
}
const savePlaylist = p => write(['playlists'], s => s.put(p));

/* ---------- Actions ---------- */

const actions = {
  import: () => $('#file').click(),
  closesheet: () => sheet.close(),
  play: d => playList(shown, Number(d.i)),
  playall: () => { shuffle = false; return playList(shown, 0); },
  shuffleall: () => { shuffle = true; return playList(shown, Math.floor(Math.random() * shown.length)); },
  mixall: () => { shuffle = true; return playList(tracks(), Math.floor(Math.random() * lib.size)); },
  toggle, next: () => skip(1), prev: () => skip(-1),
  full: () => morph(openFull),
  closefull: () => morph(closeFull),
  shuffle: () => {
    const t = current();
    shuffle = !shuffle;
    queue = shuffle ? mix(base, base.indexOf(t)) : base.slice();
    pos = queue.indexOf(t);
    syncFull();
    prepareNext();
    saveQueue();
  },
  repeat: () => { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; syncFull(); prepareNext(); saveQueue(); },
  lyrics: () => { reading = !reading; syncFull(); keepLit(); if (reading) return showLyrics(); },
  line: d => { handled = 0; seekTo(lines[d.i].at); followLyrics(); },
  findlyrics: async d => {
    const t = lib.get(d.id), known = t.artist !== 'Artiste inconnu';
    showLyrics('wait');
    let text = '', state = 'none';
    try { text = await findLyrics({ title: t.title, artist: known ? t.artist : '', length: length() }); } catch (e) { console.warn(e); state = e.busy ? 'busy' : 'off'; }
    if (text) {
      t.lyrics = text;
      try { await saveTrack(t); } catch (e) { console.warn(e); toast('Paroles affichées mais pas enregistrées : plus assez de place sur le téléphone.'); }
    }
    if (t === current() && reading) return showLyrics(state);
  },
  writelyrics: d => {
    const t = lib.get(d.id);
    openSheet(`<h2>Paroles</h2><p class="sub cut">${esc(t.title)}</p><form data-form="lyrics" data-id="${esc(d.id)}"><textarea class="field" name="lyrics" rows="12" placeholder="Colle les paroles ici" aria-label="Paroles" autocapitalize="sentences">\n${esc(t.lyrics || '')}</textarea><div class="btns"><button class="btn green">Enregistrer</button></div></form>`);
  },
  journal: () => openSheet(`<h2>Journal de lecture</h2><p class="sub">Si la musique s’arrête écran éteint, touche « Copier » juste après et envoie ce texte.</p><div class="btns"><button class="btn green" data-act="copyjournal">Copier</button></div><pre class="journal">${esc(journal.slice().reverse().join('\n')) || 'Rien pour l’instant.'}</pre>`),
  copyjournal: async () => {
    await navigator.clipboard.writeText([navigator.userAgent, navigator.standalone ? 'appli installée' : 'dans le navigateur', ...journal].join('\n'));
    toast('Journal copié.');
  },
  queue: openQueue,
  jump: d => { pos = Number(d.i); sheet.close(); return load(); },
  unqueue: d => { unqueue(d.id); openQueue(); },
  playnext: async d => {
    const t = lib.get(d.id), playing = current();
    sheet.close();
    if (!playing) return playList([t], 0);
    const after = list => { const l = list.filter(x => x !== t); l.splice(l.indexOf(playing) + 1, 0, t); return l; };
    base = after(base);
    queue = after(queue);
    pos = queue.indexOf(playing);
    prepareNext();
    saveQueue();
    toast(`« ${t.title} » passera juste après.`);
  },
  sleep: () => {
    const left = typeof sleep === 'number' ? `Arrêt dans ${Math.max(1, Math.ceil((sleep - Date.now()) / 6e4))} min.` : sleep ? 'Arrêt à la fin de la chanson.' : 'La musique s’arrêtera toute seule.';
    openSheet(`<h2>Minuteur de sommeil</h2><p class="sub">${left}</p><ul class="menu">${[15, 30, 45, 60].map(m => menuItem('sleepset', 'moon', `Dans ${m} minutes`, `data-m="${m}"`)).join('')}
      ${menuItem('sleepset', 'note', 'À la fin de la chanson', 'data-m="end"')}${sleep ? menuItem('sleepset', 'minus', 'Désactiver le minuteur', 'data-m=""') : ''}</ul>`);
  },
  sleepset: d => {
    sleep = d.m === 'end' ? 'end' : d.m ? Date.now() + d.m * 6e4 : null;
    sheet.close();
    syncFull();
    toast(!sleep ? 'Minuteur désactivé.' : sleep === 'end' ? 'Arrêt à la fin de la chanson.' : `Arrêt dans ${d.m} minutes.`);
  },
  fav: async d => {
    const t = lib.get(d.id);
    t.fav = !t.fav;
    syncFull();
    await saveTrack(t);
    if (sheet.open) sheet.close();
    if (detail || tab !== 'home') render();
  },
  menu: d => openMenu(d.id),
  tab: d => { tab = d.v; detail = null; history.replaceState(null, ''); render(); scrollTo(0, 0); },
  chip: d => { chip = chip === d.v ? '' : d.v; render(); },
  sort: d => { sort = d.v; keep('sort', sort); render(); },
  open: d => {
    if (sheet.open) sheet.close();
    if (full.open) closeFull();
    history.replaceState({ ...history.state, y: scrollY }, '');
    detail = { kind: d.kind, id: d.id };
    history.pushState({ detail }, '');
    render();
    scrollTo(0, 0);
    view.focus({ preventScroll: true });
  },
  back: () => history.back(),
  playone: d => { const all = tracks(); return playList(all, all.findIndex(t => t.id === d.id)); },
  pick: d => {
    const free = playlists.filter(p => !p.ids.includes(d.id));
    openSheet(`<h2>Ajouter à une playlist</h2><ul class="menu">${menuItem('newlist', 'plus', 'Nouvelle playlist', `data-id="${esc(d.id)}"`)}
      ${free.map(p => menuItem('addto', 'list', esc(p.name), `data-id="${esc(d.id)}" data-list="${p.id}"`)).join('')}</ul>`);
  },
  newlist: d => {
    openSheet(`<h2>Nouvelle playlist</h2><form data-form="list" data-id="${esc(d.id || '')}">${field('name', 'Nom', '', 'required')}<div class="btns"><button class="btn green">Créer la playlist</button></div></form>`);
    sheet.querySelector('.field').focus();
  },
  many: openMany,
  checkall: () => { const seen = manyBoxes(), on = !seen.every(b => b.checked); for (const b of seen) b.checked = on; syncMany(); },
  renamelist: () => {
    openSheet(`<h2>Renommer la playlist</h2><form data-form="rename" data-id="${esc(detail.id)}">${field('name', 'Nom', page('list', detail.id).name, 'required')}<div class="btns"><button class="btn green">Enregistrer</button></div></form>`);
    sheet.querySelector('.field').focus();
  },
  info: d => {
    const t = lib.get(d.id);
    openSheet(`<h2>Modifier les infos</h2><form data-form="info" data-id="${esc(d.id)}">${field('title', 'Titre', t.title, 'required')}${field('artist', 'Artiste', t.artist, 'required')}${field('album', 'Album', t.album)}<div class="btns"><button class="btn green">Enregistrer</button></div></form>`);
  },
  addto: async d => {
    const p = playlists.find(x => x.id === d.list);
    p.ids.push(d.id);
    await savePlaylist(p);
    sheet.close();
    render();
    toast(`Ajouté à « ${p.name} ».`);
  },
  unlist: async d => {
    const p = playlists.find(x => x.id === detail.id);
    p.ids = p.ids.filter(x => x !== d.id);
    await savePlaylist(p);
    sheet.close();
    render();
  },
  droplist: () => openSheet(`<h2>Supprimer la playlist ?</h2><p class="sub">Les chansons restent dans ta bibliothèque.</p><div class="btns"><button class="btn" data-act="dropyes">Supprimer</button></div>`),
  dropyes: async () => {
    const { id } = detail;
    await write(['playlists'], s => s.delete(id));
    playlists = playlists.filter(p => p.id !== id);
    sheet.close();
    history.back();
  },
  remove: async (d, b) => {
    if (!confirmed(b, 'Confirmer la suppression')) return;
    await write(['tracks', 'files'], (a, f) => { a.delete(d.id); f.delete(d.id); });
    lib.delete(d.id);
    changed();
    unqueue(d.id);
    sheet.close();
    render();
    toast('Titre supprimé.');
  },
};
function confirmed(button, label) {
  if (button.dataset.sure) return true;
  button.dataset.sure = 1;
  (button.querySelector('span') || button).textContent = label;
  return false;
}
const forms = {
  list: async (v, id) => {
    const p = { id: `p${Date.now()}`, name: v.name, ids: id ? [id] : [] };
    await savePlaylist(p);
    playlists.push(p);
    toast(`Playlist « ${p.name} » créée.`);
  },
  many: async (v, id, form) => {
    const p = playlists.find(x => x.id === id), ids = [...form.querySelectorAll(':checked')].map(b => b.value).filter(x => lib.has(x) && !p.ids.includes(x));
    await savePlaylist({ ...p, ids: [...p.ids, ...ids] });
    p.ids.push(...ids);
    toast(`${count(ids.length)} dans « ${p.name} ».`);
  },
  rename: async (v, id) => {
    const p = playlists.find(x => x.id === id);
    p.name = v.name;
    await savePlaylist(p);
  },
  lyrics: async (v, id) => {
    const t = lib.get(id);
    await saveTrack({ ...t, lyrics: v.lyrics });
    t.lyrics = v.lyrics;
    if (reading && t === current()) showLyrics();
    toast(v.lyrics ? 'Paroles enregistrées.' : 'Paroles effacées.');
  },
  info: async (v, id) => {
    const t = Object.assign(lib.get(id), v);
    await saveTrack(t);
    changed();
    if (!t.cover) { coverUrls.delete(id); colours.delete(id); } // le motif dépend de l'album
    if (t === current()) showTrack();
    toast('Infos enregistrées.');
  },
};

document.addEventListener('click', async e => {
  if (e.target === sheet) return sheet.close();
  const b = e.target.closest('[data-act]');
  if (!b) return;
  try { await actions[b.dataset.act](b.dataset, b); } catch (err) { console.error(err); toast('Action impossible. Réessaie.'); }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, values = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, v.trim()]));
  if ([...f.elements].some(x => x.required && !values[x.name])) return;
  try {
    await forms[f.dataset.form](values, f.dataset.id, f);
    sheet.close();
    render();
  } catch (err) { console.error(err); toast('Enregistrement impossible. Réessaie.'); }
});
window.addEventListener('scroll', onScroll, { passive: true });
view.addEventListener('input', e => { if (e.target.id === 'filter') { filter = e.target.value; $('#results').innerHTML = results(); } });
sheet.addEventListener('input', e => {
  if (e.target.id === 'manyfilter') {
    const words = plain(e.target.value).split(/\s+/).filter(Boolean);
    for (const li of sheet.querySelectorAll('.many li')) li.hidden = !words.every(w => li.dataset.find.includes(w));
  }
  if (sheet.querySelector('.many')) syncMany();
});
sheet.addEventListener('keydown', e => { if (e.target.id === 'manyfilter' && e.key === 'Enter') e.target.blur(); });
view.addEventListener('keydown', e => { if (e.target.id === 'filter' && e.key === 'Enter') e.target.blur(); });
full.addEventListener('input', e => { if (e.target.id === 'seek') { seeking = true; $('#t0').textContent = time(Number(e.target.value)); progress(e.target.value / e.target.max); } });
full.addEventListener('change', e => {
  if (e.target.id === 'seek') seekTo(Number(e.target.value));
});
function seekTo(at) {
  seeking = false;
  if (audio.readyState) goTo(at); else resumeAt = at;
  showTime();
}

// Barre de lecture : on peut toucher n'importe où, alors qu'iOS oblige à viser le petit rond
const scrubTo = e => {
  const { left, width } = scrub.box.getBoundingClientRect();
  scrub.at = Math.min(1, Math.max(0, (e.clientX - left) / width)) * length();
  $('#t0').textContent = time(scrub.at);
  progress(scrub.at / length());
};
full.addEventListener('pointerdown', e => {
  const box = e.target.closest('.seekbar');
  if (!box || scrub || !length()) return;
  scrub = { box, id: e.pointerId, at: 0 };
  seeking = true;
  box.setPointerCapture(e.pointerId);
  box.classList.add('on');
  scrubTo(e);
});
full.addEventListener('pointermove', e => { if (e.pointerId === scrub?.id) scrubTo(e); });
for (const type of ['pointerup', 'pointercancel']) full.addEventListener(type, e => {
  if (e.pointerId !== scrub?.id) return;
  const { box, at } = scrub;
  scrub = null;
  box.classList.remove('on');
  if (type === 'pointerup') return seekTo(at);
  seeking = false;
  showTime();
});

// Retour du téléphone : ferme d'abord la fenêtre ouverte, puis revient à la page d'avant
history.scrollRestoration = 'manual';
history.replaceState(null, '');
window.addEventListener('popstate', e => {
  if (sheet.open || full.open) {
    if (sheet.open) sheet.close(); else closeFull();
    history.pushState({ detail }, '');
    return;
  }
  detail = e.state?.detail || null;
  render();
  scrollTo(0, e.state?.y || 0);
});

// Gestes sur la pochette : gauche ou droite pour changer de chanson, vers le bas pour fermer
let from = null;
full.addEventListener('pointerdown', e => {
  const box = e.target.closest('.art');
  if (!box || from) return;
  from = { box, id: e.pointerId, x: e.clientX, y: e.clientY, way: '' };
  box.setPointerCapture(e.pointerId);
  full.classList.add('drag');
});
full.addEventListener('pointermove', e => {
  if (e.pointerId !== from?.id) return;
  const dx = e.clientX - from.x, dy = e.clientY - from.y;
  if (!from.way && Math.hypot(dx, dy) > 8) from.way = Math.abs(dx) > dy ? 'x' : 'y';
  if (from.way === 'x') from.box.style.setProperty('--dx', `${dx}px`);
  if (from.way === 'y') full.style.setProperty('--dy', `${Math.max(0, dy)}px`);
});
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, e => {
  if (e.pointerId !== from?.id) return;
  const { box, x, y, way } = from, dx = e.clientX - x, dy = e.clientY - y, done = type === 'pointerup';
  from = null;
  full.classList.remove('drag');
  if (done && way === 'y' && dy > 90) return morph(closeFull);
  full.style.removeProperty('--dy');
  box.style.removeProperty('--dx');
  if (done && way === 'x' && Math.abs(dx) > 70) skip(dx < 0 ? 1 : -1);
});
$('#file').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); };
document.addEventListener('error', e => { if (e.target.matches?.('img.cover') && !e.target.src.endsWith('icon-192.png')) e.target.src = 'icon-192.png'; }, true);

/* ---------- Démarrage ---------- */

render();

// Reprend là où l'écoute s'était arrêtée, en pause
const last = kept('queue'), lastTime = kept('time');
if (last) {
  const alive = ids => (Array.isArray(ids) ? ids : []).map(id => lib.get(id)).filter(Boolean);
  const playing = lib.get(last.queue?.[last.pos]);
  if (playing) {
    base = alive(last.base);
    queue = alive(last.queue);
    ({ shuffle, repeat } = last);
    pos = queue.indexOf(playing);
    const same = lastTime?.id === playing.id;
    lastLength = same ? lastTime.length : 0;
    load(false, same && lastTime.at < lastTime.length - 2 ? lastTime.at : 0).then(showTime);
  }
}

// Mise à jour : la nouvelle version s'installe seule dès que rien n'est en cours
const sw = navigator.serviceWorker;
let controlled = Boolean(sw?.controller), fresh = false;
const refresh = () => { if (fresh && audio.paused && !document.hidden && !importing && !document.querySelector('dialog[open], input:focus')) location.reload(); };
sw?.addEventListener('controllerchange', () => { fresh = controlled; controlled = true; refresh(); });
sw?.register('sw.js').catch(e => console.error(e));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return saveTime();
  sw?.getRegistration().then(r => r?.update()).catch(() => {}); // hors ligne : rien à faire
  refresh();
});

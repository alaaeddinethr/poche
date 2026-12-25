import { readTags } from './id3.js';

const $ = s => document.querySelector(s);
const view = $('#view'), mini = $('#mini'), sheet = $('#sheet'), full = $('#full'), audio = $('#audio');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const time = s => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

function toast(msg) {
  const t = $('#toast');
  if (t.matches(':popover-open')) t.hidePopover();
  t.textContent = msg;
  t.showPopover(); // repasse au-dessus des fenêtres ouvertes
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.hidePopover(), 3500);
}

/* ---------- Stockage sur le téléphone ---------- */

const db = await new Promise((ok, ko) => {
  const r = indexedDB.open('poche', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('tracks', { keyPath: 'id' });
    r.result.createObjectStore('playlists', { keyPath: 'id' });
    r.result.createObjectStore('files');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
const read = (store, fn) => new Promise((ok, ko) => {
  const r = fn(db.transaction(store).objectStore(store));
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
const write = (stores, fn) => new Promise((ok, ko) => {
  const tx = db.transaction(stores, 'readwrite');
  fn(...stores.map(s => tx.objectStore(s)));
  tx.oncomplete = ok;
  tx.onabort = tx.onerror = () => ko(tx.error);
});

const lib = new Map((await read('tracks', s => s.getAll())).map(t => [t.id, t]));
let playlists = await read('playlists', s => s.getAll());
const tracks = () => [...lib.values()].sort((a, b) => b.added - a.added || a.id.localeCompare(b.id, 'fr', { numeric: true }));

async function store(track, blob) {
  const t = { ...track, fav: false };
  await write(['tracks', 'files'], (a, b) => { a.put(t); b.put(blob, t.id); });
  lib.set(t.id, t);
  navigator.storage?.persist?.();
}
const saveError = e => (e?.name === 'QuotaExceededError'
  ? 'Plus assez de place sur le téléphone. Supprime des titres et réessaie.'
  : 'Ce fichier n’a pas pu être enregistré. Réessaie.');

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

async function importFiles(files) {
  let ok = 0, known = 0, bad = 0;
  const added = Date.now(); // même date pour tout l'import : l'ordre des pistes est gardé
  for (const f of files) {
    const ext = f.name.split('.').pop().toLowerCase(), id = `import:${f.name}:${f.size}`;
    if (!TYPES[ext] || !f.size) { bad++; continue; }
    if (lib.has(id)) { known++; continue; }
    if (files.length > 1) toast(`Import de ${ok + 1} sur ${files.length}`);
    try {
      const tags = await readTags(f);
      await store({
        id, title: tags.title || f.name.replace(/\.[^.]+$/, ''), artist: tags.artist || 'Artiste inconnu',
        album: tags.album || '', cover: tags.cover || null, added,
      }, new Blob([await f.arrayBuffer()], { type: TYPES[ext] }));
      ok++;
    } catch (e) {
      console.error(e);
      if (e?.name === 'QuotaExceededError') { toast(saveError(e)); break; }
      bad++;
    }
  }
  const msg = [];
  if (ok) msg.push(`${ok} titre${ok > 1 ? 's' : ''} dans ta poche.`);
  if (known) msg.push(`${known} déjà présent${known > 1 ? 's' : ''}.`);
  if (bad) msg.push(`${bad} fichier${bad > 1 ? 's' : ''} non lisible${bad > 1 ? 's' : ''} (formats acceptés : MP3, M4A, AAC, WAV, FLAC).`);
  if (msg.length) toast(msg.join(' '));
  if (ok) { tab = 'home'; detail = null; }
  render();
}

/* ---------- Lecture ---------- */

let base = [], queue = [], pos = -1, shuffle = false, repeat = 'off', ticket = 0, unlocked = false;
let currentUrl = '', prepared = null; // prepared : titre suivant déjà prêt, pour enchaîner écran verrouillé
const current = () => queue[pos];
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';

function mix(list, start) {
  const rest = list.filter((_, i) => i !== start);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [list[start], ...rest];
}
function playList(list, i) {
  if (!list.length) return;
  base = list.slice();
  queue = shuffle ? mix(base, i) : base.slice();
  pos = shuffle ? 0 : i;
  load();
}
function nextPos() {
  if (pos + 1 < queue.length) return pos + 1;
  return repeat === 'all' && queue.length ? 0 : -1;
}
async function prepareNext() {
  const t = queue[nextPos()];
  if (prepared && prepared.id === t?.id) return;
  if (prepared) { URL.revokeObjectURL(prepared.url); prepared = null; }
  if (!t || !lib.has(t.id) || t === current()) return;
  const mine = ticket, blob = await read('files', s => s.get(t.id));
  if (mine === ticket && blob && !prepared && queue[nextPos()]?.id === t.id) prepared = { id: t.id, url: URL.createObjectURL(blob) };
}
async function load() {
  const t = current(), mine = ++ticket;
  let src;
  if (prepared?.id === t.id) {
    src = prepared.url;
    prepared = null;
  } else {
    // iOS n'autorise la lecture que pendant l'appui : on débloque le lecteur avant d'attendre le fichier.
    if (!unlocked) { audio.src = SILENCE; audio.play().catch(() => {}); }
    const blob = await read('files', s => s.get(t.id));
    if (mine !== ticket) return;
    if (!blob) return toast('Ce fichier a disparu du téléphone. Supprime le titre puis réimporte-le.');
    src = URL.createObjectURL(blob);
  }
  unlocked = true;
  const old = currentUrl;
  currentUrl = src;
  audio.src = src;
  if (old.startsWith('blob:')) URL.revokeObjectURL(old);
  start();
  showTrack();
  prepareNext();
  if (lib.has(t.id)) { t.played = Date.now(); write(['tracks'], s => s.put(t)).catch(e => console.warn(e)); }
}
const start = () => audio.play().catch(e => { if (e.name === 'NotAllowedError') toast('Appuie sur lecture pour démarrer.'); });

function skip(dir) {
  if (dir < 0) {
    if (audio.currentTime > 3 || pos === 0) { audio.currentTime = 0; return; }
    pos--;
  } else {
    const n = nextPos();
    if (n < 0) return;
    pos = n;
  }
  load();
}
const toggle = () => { if (!current()) return; if (audio.error) load(); else if (audio.paused) start(); else audio.pause(); };

audio.onended = () => {
  if (audio.src === SILENCE) return;
  if (repeat === 'one' || (repeat === 'all' && queue.length === 1)) { audio.currentTime = 0; start(); } else skip(1);
};
audio.onerror = () => {
  if (!current() || audio.src === SILENCE) return;
  toast('Ce fichier ne peut pas être lu sur ce téléphone.');
};
audio.onplay = audio.onpause = () => {
  const playing = !audio.paused;
  document.body.classList.toggle('is-playing', playing);
  for (const b of document.querySelectorAll('[data-act=toggle]')) {
    b.innerHTML = icon(playing ? 'pause' : 'play');
    b.setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
};
let seeking = false;
const progress = x => document.documentElement.style.setProperty('--p', `${(x * 100).toFixed(2)}%`);
audio.ontimeupdate = audio.ondurationchange = () => {
  const s = $('#seek'), d = audio.duration;
  if (!Number.isFinite(d)) return;
  if (!seeking) progress(audio.currentTime / d);
  if (s && !seeking) {
    s.max = d;
    s.value = audio.currentTime;
    s.setAttribute('aria-valuetext', time(audio.currentTime));
    $('#t0').textContent = time(audio.currentTime);
    $('#t1').textContent = time(d);
  }
  try { navigator.mediaSession?.setPositionState({ duration: d, position: Math.min(audio.currentTime, d) }); } catch { /* durée pas encore connue */ }
};
if ('mediaSession' in navigator) {
  const on = (a, f) => navigator.mediaSession.setActionHandler(a, f);
  on('play', start);
  on('pause', () => audio.pause());
  on('nexttrack', () => skip(1));
  on('previoustrack', () => skip(-1));
  on('seekto', e => { audio.currentTime = e.seekTime; });
}

/* ---------- Écrans ---------- */

let tab = 'home', detail = null, filter = '', chip = '';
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
const PAGES = {
  all: () => ({ name: 'Toutes les chansons', sub: 'Collection', items: tracks(), art: tileArt('all', 'note') }),
  fav: () => ({ name: 'Favoris', sub: 'Collection', items: tracks().filter(t => t.fav), art: tileArt('fav', 'heart') }),
  list: id => {
    const p = playlists.find(x => x.id === id);
    if (!p) return null;
    const items = p.ids.map(x => lib.get(x)).filter(Boolean);
    return { name: p.name, sub: 'Playlist', items, art: items.length ? img(cover(items[0])) : tileArt('', 'note') };
  },
  album: id => {
    const items = tracks().filter(t => t.album === id);
    const by = new Set(items.map(t => t.artist));
    return items.length ? { name: id, sub: `Album • ${by.size > 1 ? 'Artistes variés' : items[0].artist}`, items, art: img(cover(items.find(t => t.cover) || items[0])) } : null;
  },
  artist: id => {
    const items = tracks().filter(t => t.artist === id);
    return items.length ? { name: id, sub: 'Artiste', items, art: `<span class="round">${img(cover(items.find(t => t.cover) || items[0]))}</span>` } : null;
  },
};
const page = (kind, id = '') => { const p = PAGES[kind](id); return p && { ...p, kind, id }; };
const names = key => [...new Set(tracks().map(t => t[key]).filter(Boolean))];
const open = p => `data-act="open" data-kind="${p.kind}" data-id="${esc(p.id)}"`;

const welcome = () => `<h1>${greeting()}</h1>${empty('Ajoute ta première chanson', 'Tes chansons restent sur ton téléphone et s’écoutent sans connexion.',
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
  const albums = names('album').map(a => page('album', a));
  const quick = [page('all'), page('fav'), ...playlists.map(p => page('list', p.id)), ...albums].slice(0, 6);
  const heard = tracks().filter(t => t.played).sort((a, b) => b.played - a.played).slice(0, 10);
  return `<div class="head"><h1>${greeting()}</h1></div>
    <div class="quick">${quick.map(p => `<button ${open(p)}>${p.art}<strong>${esc(p.name)}</strong></button>`).join('')}</div>
    ${shelf('Écoutés récemment', heard.map(songCard))}
    ${shelf('Ajoutés récemment', tracks().slice(0, 10).map(songCard))}
    ${shelf('Tes albums', albums.slice(0, 12).map(pageCard))}
    ${shelf('Tes artistes', names('artist').slice(0, 12).map(a => pageCard(page('artist', a))))}`;
}

const HUES = ['#d1105a', '#1d7a4c', '#6a3df0', '#c2410c', '#1e4fb8', '#8b2f8f', '#0f766e', '#9a5b13'];
function results() {
  const words = plain(filter).split(/\s+/).filter(Boolean);
  if (!words.length) {
    const artists = names('artist');
    return artists.length ? `<h2>Parcourir tes artistes</h2><div class="browse">${artists.map((a, i) => {
      const p = page('artist', a);
      return `<button ${open(p)} style="background:${HUES[i % HUES.length]}"><strong>${esc(a)}</strong>${img(cover(p.items.find(t => t.cover) || p.items[0]))}</button>`;
    }).join('')}</div>` : empty('Rien à chercher pour l’instant', 'Importe des chansons pour les retrouver ici.');
  }
  shown = tracks().filter(t => words.every(w => plain(`${t.title} ${t.artist} ${t.album}`).includes(w)));
  return shown.length ? rows() : empty('Aucune chanson trouvée', 'Vérifie l’orthographe ou cherche un autre mot.');
}
const renderSearch = () => `<div class="head"><h1>Rechercher</h1></div>
  <div class="search">${icon('search')}<input type="search" id="filter" value="${esc(filter)}" placeholder="Titre, artiste ou album" aria-label="Chercher dans mes chansons" enterkeyhint="search" autocomplete="off"></div>
  <div id="results">${results()}</div>`;

function renderLibrary() {
  const chips = [['list', 'Playlists'], ['album', 'Albums'], ['artist', 'Artistes']];
  const lists = [page('fav'), ...playlists.map(p => page('list', p.id))];
  const albums = () => names('album').map(a => page('album', a)), artists = () => names('artist').map(a => page('artist', a));
  const items = chip === 'list' ? lists : chip === 'album' ? albums() : chip === 'artist' ? artists() : [page('all'), ...lists, ...albums(), ...artists()];
  return `<div class="head"><h1>Bibliothèque</h1><button class="icon end" data-act="newlist" aria-label="Créer une playlist">${icon('plus')}</button></div>
    <div class="chips" role="group" aria-label="Filtrer">${chips.map(([v, n]) => `<button data-act="chip" data-v="${v}" aria-pressed="${v === chip}">${n}</button>`).join('')}</div>
    ${items.length ? `<ul class="rows big">${items.map(p => `<li><button class="main ${p.kind === 'artist' ? 'round' : ''}" ${open(p)}>${p.art}
      <span class="txt"><strong class="cut">${esc(p.name)}</strong><span class="sub cut">${esc(p.sub)}${p.kind === 'artist' ? '' : ` • ${count(p.items.length)}`}</span></span></button></li>`).join('')}</ul>`
    : empty('Rien ici pour l’instant', 'Importe des chansons pour remplir ta bibliothèque.')}`;
}

function renderDetail(p) {
  shown = p.items;
  const first = p.items.find(t => t.cover) || p.items[0];
  const none = p.kind === 'fav' ? empty('Aucun favori', 'Touche le cœur pendant la lecture d’une chanson pour la retrouver ici.')
    : empty('Playlist vide', 'Ouvre le menu d’une chanson pour l’ajouter ici.');
  const fixed = { all: '#0f6a3b', fav: '#4a35b0' }[p.kind];
  view.style.setProperty('--head', fixed || colours.get(first?.id) || '#3a3a3a');
  if (!fixed && first && !colours.has(first.id)) colourOf(first).then(c => { if (detail?.kind === p.kind && detail.id === p.id) view.style.setProperty('--head', c); });
  return `<div class="hero"><button class="icon start" data-act="back" aria-label="Retour">${icon('back')}</button>${p.art}
      <h1>${esc(p.name)}</h1><p class="sub">${esc(p.sub)} • ${count(p.items.length)}</p>
      <div class="bar">${p.kind === 'list' ? `<button class="icon start" data-act="droplist" aria-label="Supprimer la playlist">${icon('trash')}</button>` : ''}
        ${shown.length ? `<button class="icon ${p.kind === 'list' ? '' : 'start'}" data-act="shuffleall" aria-label="Lecture aléatoire">${icon('shuffle')}</button><button class="play" data-act="playall" aria-label="Tout lire">${icon('play')}</button>` : ''}</div></div>
    ${shown.length ? rows() : none}`;
}
function render() {
  const p = detail && page(detail.kind, detail.id);
  if (!p) detail = null;
  view.innerHTML = p ? renderDetail(p) : { home: renderHome, search: renderSearch, library: renderLibrary }[tab]();
  for (const b of document.querySelectorAll('nav [data-act=tab]')) {
    if (b.dataset.v === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
}

function showTrack() {
  const t = current();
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
  const t = current(), saved = lib.get(t.id);
  const reps = { off: 'désactivée', all: 'toute la liste', one: 'ce titre' };
  full.innerHTML = `<div class="top"><button class="icon" data-act="closefull" aria-label="Fermer le lecteur">${icon('close')}</button><p class="cut">${esc(t.album || 'Lecture en cours')}</p>
      ${saved ? `<button class="icon" data-act="menu" data-id="${esc(t.id)}" aria-label="Options">${icon('more')}</button>` : '<span class="icon"></span>'}</div>
    <div class="art">${img(cover(t))}</div>
    <div class="in">
      <div class="title"><div><h2 class="cut">${esc(t.title)}</h2><p class="cut">${esc(t.artist)}</p></div>
        ${saved ? `<button class="icon end" data-act="fav" data-id="${esc(t.id)}" aria-pressed="${saved.fav}" aria-label="Favori">${icon('heart')}</button>` : ''}</div>
      <div class="seekbar"><div class="seam"></div><input id="seek" type="range" min="0" max="${audio.duration || 1}" step="any" value="${audio.currentTime}" aria-label="Position dans le titre"></div>
      <div class="times"><span id="t0">${time(audio.currentTime)}</span><span id="t1">${time(audio.duration)}</span></div>
      <div class="ctrl">
        <button class="icon" data-act="shuffle" aria-pressed="${shuffle}" aria-label="Lecture aléatoire">${icon('shuffle')}</button>
        <button class="icon skip" data-act="prev" aria-label="Titre précédent">${icon('prev')}</button>
        ${toggleBtn('big')}
        <button class="icon skip" data-act="next" aria-label="Titre suivant">${icon('next')}</button>
        <button class="icon" data-act="repeat" aria-pressed="${repeat !== 'off'}" aria-label="Répétition : ${reps[repeat]}">${icon('repeat')}${repeat === 'one' ? '<sup>1</sup>' : ''}</button>
      </div></div>`;
}

const closeBtn = `<div class="top"><button class="icon" data-act="closesheet" aria-label="Fermer">${icon('close')}</button></div>`;
function openSheet(html) {
  sheet.innerHTML = closeBtn + html;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
function openMenu(id) {
  const t = lib.get(id), pl = detail?.kind === 'list';
  const item = (act, ic, text, more = '') => `<li><button data-act="${act}" data-id="${esc(id)}" ${more}>${icon(ic)}<span>${text}</span></button></li>`;
  openSheet(`<div class="song">${img(cover(t))}<div><h2>${esc(t.title)}</h2><p class="sub">${esc(t.artist)}</p></div></div><ul class="menu">
    ${item('fav', 'heart', t.fav ? 'Retirer des favoris' : 'Ajouter aux favoris', `aria-pressed="${t.fav}"`)}
    ${playlists.filter(p => !p.ids.includes(id)).map(p => item('addto', 'list', `Ajouter à « ${esc(p.name)} »`, `data-list="${p.id}"`)).join('')}
    ${item('newlist', 'plus', 'Ajouter à une nouvelle playlist')}
    ${pl ? item('unlist', 'close', 'Retirer de cette playlist') : ''}
    ${item('remove', 'trash', 'Supprimer du téléphone', 'class="danger"')}</ul>`);
}
const savePlaylist = p => write(['playlists'], s => s.put(p));

/* ---------- Actions ---------- */

const actions = {
  import: () => $('#file').click(),
  closesheet: () => sheet.close(),
  play: d => playList(shown, Number(d.i)),
  playall: () => { shuffle = false; playList(shown, 0); },
  shuffleall: () => { shuffle = true; playList(shown, Math.floor(Math.random() * shown.length)); },
  toggle, next: () => skip(1), prev: () => skip(-1),
  full: () => { renderFull(); full.showModal(); },
  closefull: () => full.close(),
  shuffle: () => {
    const t = current();
    shuffle = !shuffle;
    queue = shuffle ? mix(base, base.indexOf(t)) : base.slice();
    pos = queue.indexOf(t);
    renderFull();
    prepareNext();
  },
  repeat: () => { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; renderFull(); prepareNext(); },
  fav: async d => {
    const t = lib.get(d.id);
    t.fav = !t.fav;
    await write(['tracks'], s => s.put(t));
    if (full.open) renderFull();
    if (sheet.open) sheet.close();
    render();
  },
  menu: d => openMenu(d.id),
  tab: d => { tab = d.v; detail = null; render(); scrollTo(0, 0); },
  chip: d => { chip = chip === d.v ? '' : d.v; render(); },
  open: d => { detail = { kind: d.kind, id: d.id, from: scrollY }; render(); scrollTo(0, 0); },
  back: () => { const y = detail.from; detail = null; render(); scrollTo(0, y); },
  playone: d => { const all = tracks(); playList(all, all.findIndex(t => t.id === d.id)); },
  newlist: d => {
    openSheet(`<h2>Nouvelle playlist</h2><form data-form="list" data-id="${esc(d.id || '')}"><input class="field" name="name" required maxlength="60" placeholder="Nom de la playlist" aria-label="Nom de la playlist" autocomplete="off"><div class="btns"><button class="btn green">Créer la playlist</button></div></form>`);
    sheet.querySelector('.field').focus();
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
    detail = null;
    sheet.close();
    render();
  },
  remove: async (d, b) => {
    if (!confirmed(b, 'Confirmer la suppression')) return;
    await write(['tracks', 'files'], (a, f) => { a.delete(d.id); f.delete(d.id); });
    lib.delete(d.id);
    if (current() && current().id !== d.id) {
      const t = current(), keep = x => x.id !== d.id;
      base = base.filter(keep);
      queue = queue.filter(keep);
      pos = queue.indexOf(t);
      prepareNext();
    }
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

document.addEventListener('click', async e => {
  if (e.target === sheet) return sheet.close();
  const b = e.target.closest('[data-act]');
  if (!b) return;
  try { await actions[b.dataset.act](b.dataset, b); } catch (err) { console.error(err); toast('Action impossible. Réessaie.'); }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const name = new FormData(e.target).get('name').trim(), id = e.target.dataset.id;
  if (!name) return;
  const p = { id: `p${Date.now()}`, name, ids: id ? [id] : [] };
  await savePlaylist(p);
  playlists.push(p);
  sheet.close();
  render();
  toast(`Playlist « ${name} » créée.`);
});
view.addEventListener('input', e => { if (e.target.id === 'filter') { filter = e.target.value; $('#results').innerHTML = results(); } });
view.addEventListener('keydown', e => { if (e.target.id === 'filter' && e.key === 'Enter') e.target.blur(); });
full.addEventListener('input', e => { if (e.target.id === 'seek') { seeking = true; $('#t0').textContent = time(Number(e.target.value)); progress(e.target.value / e.target.max); } });
full.addEventListener('change', e => { if (e.target.id === 'seek') { seeking = false; audio.currentTime = Number(e.target.value); } });

// Gestes sur la pochette : gauche ou droite pour changer de chanson, vers le bas pour fermer
let from = null;
const drag = (art, x, y) => { art.style.setProperty('--dx', `${x}px`); art.style.setProperty('--dy', `${Math.max(0, y)}px`); };
full.addEventListener('pointerdown', e => {
  const art = e.target.closest('.art');
  if (!art) return;
  from = { art, x: e.clientX, y: e.clientY };
  art.setPointerCapture(e.pointerId);
  art.classList.add('drag');
});
full.addEventListener('pointermove', e => { if (from) drag(from.art, e.clientX - from.x, e.clientY - from.y); });
for (const type of ['pointerup', 'pointercancel']) full.addEventListener(type, e => {
  if (!from) return;
  const { art, x, y } = from, dx = e.clientX - x, dy = e.clientY - y;
  from = null;
  art.classList.remove('drag');
  drag(art, 0, 0);
  if (type === 'pointercancel') return;
  if (dy > 90 && dy > Math.abs(dx)) full.close();
  else if (Math.abs(dx) > 70) skip(dx < 0 ? 1 : -1);
});
$('#file').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); };
document.addEventListener('error', e => { if (e.target.matches?.('img.cover') && !e.target.src.endsWith('icon-192.png')) e.target.src = 'icon-192.png'; }, true);

render();
navigator.serviceWorker?.register('sw.js').catch(e => console.error(e));

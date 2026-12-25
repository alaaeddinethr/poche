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

// Teint le jean avec la couleur dominante de la pochette, assez sombre pour garder le texte lisible
async function dye(t) {
  const root = document.documentElement.style;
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
    if (t !== current()) return;
    const hue = best[0] ? best[1] / best[0] : 215, sat = best[0] < grey / 2 ? 18 : Math.round(44 + 24 * Math.min(1, best[2] / best[0]));
    root.setProperty('--tint', `hsl(${Math.round(hue)} ${sat}% 28%)`);
    root.setProperty('--tint-deep', `hsl(${Math.round(hue)} ${sat}% 19%)`);
  } catch { // pochette protégée ou illisible : jean bleu
    if (t !== current()) return;
    root.removeProperty('--tint');
    root.removeProperty('--tint-deep');
  }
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
  section = 'all';
  openList = null;
  filter = '';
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

let section = 'all', openList = null, filter = '';
let shown = []; // titres affichés, dans l'ordre
const plain = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const toggleBtn = cls => `<button class="icon ${cls}" data-act="toggle" aria-label="${audio.paused ? 'Lecture' : 'Pause'}">${icon(audio.paused ? 'play' : 'pause')}</button>`;

const bars = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>';
const row = (t, i) => `<li data-track="${esc(t.id)}" class="${current()?.id === t.id ? 'playing' : ''}">
    <button class="main" data-act="play" data-i="${i}"><span class="thumb">${img(cover(t))}${bars}</span>
      <span class="txt"><strong>${esc(t.title)}</strong><span>${esc(t.artist)}</span></span></button>
    <button class="icon" data-act="menu" data-id="${esc(t.id)}" aria-label="Options pour ${esc(t.title)}">${icon('more')}</button></li>`;
const pocket = (covers, inside) => `<section class="pocket"><div class="fan">${covers.reverse().map(img).join('')}</div>
  <svg viewBox="0 0 340 200" aria-hidden="true"><defs><pattern id="twill" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(25)"><path d="M.5 0v5" stroke="#fff" stroke-opacity=".08"/></pattern></defs>
    <path id="shape" class="denim" d="M0 14Q0 0 14 0H326Q340 0 340 14V140Q340 152 329 155L180 198Q170 201 160 198L11 155Q0 152 0 140Z"/><use href="#shape" style="fill:url(#twill)"/>
    <path class="stitch" d="M11 13H329M11 23H329M11 34V138Q11 144 17 146L163 187Q170 189 177 187L323 146Q329 144 329 138V34"/></svg>
  <div class="in">${inside}</div></section>`;
function list() {
  const albums = new Map(shown.map(t => [t.album || t.id, t]).reverse()); // une pochette par album
  return `${pocket([...albums.values()].reverse().slice(0, 3).map(cover), `<p>${shown.length} chanson${shown.length > 1 ? 's' : ''}</p>
      <div><button class="btn gold" data-act="playall">${icon('play')}Tout lire</button><button class="round" data-act="shuffleall" aria-label="Lecture aléatoire">${icon('shuffle')}</button></div>`)}${rows()}`;
}
const rows = () => `<ul class="rows">${shown.map(row).join('')}</ul>`;
const empty = (title, text, btn = '') => `<div class="empty"><h2>${title}</h2><p>${text}</p><div class="btns">${btn}</div></div>`;

const welcome = `${pocket([], `<p>Ta poche est vide</p><div><button class="btn gold" data-act="import">${icon('plus')}Importer des chansons</button></div>`)}
  <div class="empty"><h2>Ajoute ta première chanson</h2>
  <ol><li>Achète ou récupère ta chanson en MP3 ou M4A. Dans Safari, elle arrive dans Fichiers, dossier Téléchargements.</li>
  <li>Si c’est un fichier ZIP, touche-le dans Fichiers pour l’ouvrir.</li>
  <li>Reviens ici, touche Importer et choisis une ou plusieurs chansons.</li></ol></div>`;

function filtered() {
  const words = plain(filter).split(/\s+/).filter(Boolean);
  shown = tracks().filter(t => words.every(w => plain(`${t.title} ${t.artist} ${t.album}`).includes(w)));
  return shown.length ? (words.length ? rows() : list()) : empty('Aucune chanson trouvée', 'Vérifie l’orthographe ou cherche un autre mot.');
}
function render() {
  const pl = section === 'lists' && playlists.find(p => p.id === openList);
  let title = 'Ma poche', body;
  if (section === 'all') {
    body = lib.size ? `<div class="search">${icon('search')}<input type="search" id="filter" value="${esc(filter)}" placeholder="Titre, artiste ou album" aria-label="Chercher dans ma poche" enterkeyhint="search" autocomplete="off"></div>
      <div id="results">${filtered()}</div>` : welcome;
  } else if (section === 'fav') {
    title = 'Favoris';
    shown = tracks().filter(t => t.fav);
    body = shown.length ? list() : empty('Aucun favori', 'Touche le cœur pendant la lecture d’une chanson pour la retrouver ici.');
  } else if (pl) {
    title = esc(pl.name);
    shown = pl.ids.map(id => lib.get(id)).filter(Boolean);
    body = `${shown.length ? list() : empty('Playlist vide', 'Ouvre le menu d’une chanson pour l’ajouter ici.')}
      <button class="btn quiet more" data-act="droplist">Supprimer la playlist</button>`;
  } else {
    title = 'Playlists';
    body = `${playlists.length ? `<ul class="tiles">${playlists.map(p => {
      const items = p.ids.map(id => lib.get(id)).filter(Boolean), covers = items.slice(0, items.length > 3 ? 4 : 1);
      return `<li><button data-act="openlist" data-id="${p.id}"><span class="mosaic">${covers.map(t => img(cover(t))).join('') || icon('list')}</span>
        <strong>${esc(p.name)}</strong><span class="sub">${items.length} chanson${items.length > 1 ? 's' : ''}</span></button></li>`;
    }).join('')}</ul>` : empty('Aucune playlist', 'Crée ta première playlist, puis ajoute des chansons depuis leur menu.')}
      <button class="btn" data-act="newlist">Créer une playlist</button>`;
  }
  view.innerHTML = `<div class="head">${pl ? `<button class="icon" data-act="closelist" aria-label="Retour aux playlists">${icon('back')}</button>` : ''}<h1>${title}</h1></div>${body}`;
  for (const b of document.querySelectorAll('nav [data-act=section]')) {
    if (b.dataset.v === section) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
}

function showTrack() {
  const t = current();
  mini.hidden = false;
  mini.innerHTML = `<button class="open" data-act="full" aria-label="Ouvrir le lecteur : ${esc(t.title)}"><span class="slot">${img(cover(t))}</span>
    <span class="txt"><strong>${esc(t.title)}</strong><span>${esc(t.artist)}</span></span></button>${toggleBtn('')}
    <button class="icon" data-act="next" aria-label="Titre suivant">${icon('next')}</button><div class="seam"></div>`;
  dye(t);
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
  full.innerHTML = `<div class="top"><button class="icon" data-act="closefull" aria-label="Fermer le lecteur">${icon('close')}</button></div>
    <div class="art">${img(cover(t))}</div>
    <div class="flap"><div class="in">
      <div class="title"><div><h2>${esc(t.title)}</h2><p>${esc(t.artist)}</p></div>
        ${saved ? `<button class="icon" data-act="fav" data-id="${esc(t.id)}" aria-pressed="${saved.fav}" aria-label="Favori">${icon('heart')}</button>` : ''}</div>
      <div class="seekbar"><div class="seam"></div><input id="seek" type="range" min="0" max="${audio.duration || 1}" step="any" value="${audio.currentTime}" aria-label="Position dans le titre"></div>
      <div class="times"><span id="t0">${time(audio.currentTime)}</span><span id="t1">${time(audio.duration)}</span></div>
      <div class="ctrl">
        <button class="icon" data-act="shuffle" aria-pressed="${shuffle}" aria-label="Lecture aléatoire">${icon('shuffle')}</button>
        <button class="icon skip" data-act="prev" aria-label="Titre précédent">${icon('prev')}</button>
        ${toggleBtn('big')}
        <button class="icon skip" data-act="next" aria-label="Titre suivant">${icon('next')}</button>
        <button class="icon" data-act="repeat" aria-pressed="${repeat !== 'off'}" aria-label="Répétition : ${reps[repeat]}">${icon('repeat')}${repeat === 'one' ? '<sup>1</sup>' : ''}</button>
      </div></div></div>`;
}

const closeBtn = `<div class="top"><button class="icon" data-act="closesheet" aria-label="Fermer">${icon('close')}</button></div>`;
function openSheet(html) {
  sheet.innerHTML = closeBtn + html;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
function openMenu(id) {
  const t = lib.get(id), pl = section === 'lists' && openList;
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
  section: d => { section = d.v; openList = null; render(); scrollTo(0, 0); },
  openlist: d => { openList = d.id; render(); },
  closelist: () => { openList = null; render(); },
  newlist: d => {
    openSheet(`<h2>Nouvelle playlist</h2><form data-form="list" data-id="${esc(d.id || '')}"><input class="field" name="name" required maxlength="60" placeholder="Nom de la playlist" aria-label="Nom de la playlist" autocomplete="off"><div class="btns"><button class="btn">Créer la playlist</button></div></form>`);
    sheet.querySelector('.field').focus();
  },
  addto: async d => {
    const p = playlists.find(x => x.id === d.list);
    p.ids.push(d.id);
    await savePlaylist(p);
    sheet.close();
    toast(`Ajouté à « ${p.name} ».`);
  },
  unlist: async d => {
    const p = playlists.find(x => x.id === openList);
    p.ids = p.ids.filter(x => x !== d.id);
    await savePlaylist(p);
    sheet.close();
    render();
  },
  droplist: async (d, b) => {
    if (!confirmed(b, 'Confirmer la suppression')) return;
    await write(['playlists'], s => s.delete(openList));
    playlists = playlists.filter(p => p.id !== openList);
    openList = null;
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
view.addEventListener('input', e => { if (e.target.id === 'filter') { filter = e.target.value; $('#results').innerHTML = filtered(); } });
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

document.body.classList.add('fresh'); // les pochettes sortent de la poche à l'ouverture seulement
render();
setTimeout(() => document.body.classList.remove('fresh'), 1200);
navigator.serviceWorker?.register('sw.js').catch(e => console.error(e));

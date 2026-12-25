import { readTags } from './id3.js';

const $ = s => document.querySelector(s);
const view = $('#view'), mini = $('#mini'), sheet = $('#sheet'), full = $('#full'), audio = $('#audio');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const first = v => (Array.isArray(v) ? v[0] : v);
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
const tracks = () => [...lib.values()].sort((a, b) => b.added - a.added);

async function store(track, blob) {
  const t = { ...track, fav: false, added: Date.now() };
  await write(['tracks', 'files'], (a, b) => { a.put(t); b.put(blob, t.id); });
  lib.set(t.id, t);
  navigator.storage?.persist?.();
}
const saveError = e => (e?.name === 'QuotaExceededError'
  ? 'Plus assez de place sur le téléphone. Supprime des titres et réessaie.'
  : 'Téléchargement interrompu. Vérifie ta connexion et réessaie.');

const coverUrls = new Map();
function cover(t) {
  if (!(t.cover instanceof Blob)) return t.cover || 'icon-192.png';
  if (!coverUrls.has(t.id)) coverUrls.set(t.id, URL.createObjectURL(t.cover));
  return coverUrls.get(t.id);
}
const img = src => `<img class="cover" src="${esc(src)}" alt="" loading="lazy">`;

/* ---------- Catalogue libre (Internet Archive) ---------- */

const STYLES = [['Tout', ''], ['Hip-hop', 'hip-hop'], ['Rap', 'rap'], ['Lo-fi', 'lo-fi'], ['Électro', 'electronic'], ['House', 'house'],
  ['Techno', 'techno'], ['Reggae', 'reggae'], ['Pop', 'pop'], ['Rock', 'rock'], ['Soul', 'soul'], ['Jazz', 'jazz'],
  ['Folk', 'folk'], ['Ambient', 'ambient'], ['Piano', 'piano'], ['Monde', 'world']];
const PAGE = 24;

async function json(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// Uniquement des labels indépendants et des licences Creative Commons, qui autorisent le téléchargement.
async function searchAlbums(text, style, page) {
  const q = ['collection:netlabels', 'mediatype:audio', 'licenseurl:*creativecommons*', 'format:"VBR MP3"'];
  if (style) q.push(`subject:"${style}"`);
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (words) q.push(...words.split(' ').map(w => `(title:${w} OR creator:${w} OR subject:${w})`));
  const p = new URLSearchParams({ q: q.join(' AND '), rows: PAGE, page, output: 'json' });
  for (const f of ['identifier', 'title', 'creator']) p.append('fl[]', f);
  p.append('sort[]', 'downloads desc');
  const { response } = await json(`https://archive.org/advancedsearch.php?${p}`);
  return { total: response.numFound, albums: response.docs };
}

const seconds = v => (v ? String(v).split(':').reduce((a, x) => a * 60 + Number(x), 0) : null);

async function getAlbum(id) {
  const { metadata: m, files } = await json(`https://archive.org/metadata/${encodeURIComponent(id)}`);
  const album = first(m.title) || id, artist = first(m.creator) || 'Artiste inconnu';
  const licence = first(m.licenseurl) || '', art = `https://archive.org/services/img/${encodeURIComponent(id)}`;
  const list = files.filter(f => f.format === 'VBR MP3').map(f => ({
    id: `${id}/${f.name}`,
    title: first(f.title) || f.name.replace(/^.*\//, '').replace(/\.mp3$/i, '').replace(/_/g, ' '),
    artist: first(f.artist) || first(f.creator) || artist,
    album, licence, cover: art, duration: seconds(f.length),
    url: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
  }));
  return { id, album, artist, licence, cover: art, tracks: list };
}

/* ---------- Téléchargement ---------- */

const jobs = new Map(); // id → pourcentage

function dlButton(t) {
  if (lib.has(t.id)) return `<span class="icon dl done" role="img" aria-label="Dans ta poche">${icon('check')}</span>`;
  if (jobs.has(t.id)) return `<span class="icon dl" role="progressbar" aria-label="Téléchargement" aria-valuenow="${jobs.get(t.id)}">${jobs.get(t.id)} %</span>`;
  return `<button class="icon dl" data-act="download" data-id="${esc(t.id)}" aria-label="Télécharger ${esc(t.title)}">${icon('down')}</button>`;
}
function refreshDl(t) {
  for (const el of document.querySelectorAll('[data-dl]')) if (el.dataset.dl === t.id) el.innerHTML = dlButton(t);
}

async function download(t) {
  if (lib.has(t.id) || jobs.has(t.id)) return true;
  jobs.set(t.id, 0);
  refreshDl(t);
  try {
    const r = await fetch(t.url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const total = Number(r.headers.get('content-length')), parts = [];
    let got = 0;
    for (const reader = r.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      const pct = total ? Math.min(99, Math.floor(got / total * 100)) : 0;
      if (pct !== jobs.get(t.id)) { jobs.set(t.id, pct); refreshDl(t); }
    }
    if (total && got < total) throw new Error('fichier incomplet');
    await store(t, new Blob(parts, { type: 'audio/mpeg' }));
    // Le serveur des pochettes interdit la lecture directe : on garde la réponse telle quelle, sw.js la ressert.
    try { await (await caches.open('covers')).put(t.cover, await fetch(t.cover, { mode: 'no-cors' })); } catch (e) { console.warn('Pochette non gardée', e); }
    prepareNext();
    return true;
  } catch (e) {
    console.error(e);
    toast(saveError(e));
    return false;
  } finally {
    jobs.delete(t.id);
    refreshDl(t);
    if (tab === 'library') render();
  }
}

/* ---------- Import de fichiers ---------- */

const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac' };

async function importFiles(files) {
  let ok = 0, known = 0, bad = 0;
  for (const f of files) {
    const ext = f.name.split('.').pop().toLowerCase(), id = `import:${f.name}:${f.size}`;
    if (!TYPES[ext] || !f.size) { bad++; continue; }
    if (lib.has(id)) { known++; continue; }
    if (files.length > 1) toast(`Import de ${ok + 1} sur ${files.length}`);
    try {
      const tags = await readTags(f);
      await store({
        id, title: tags.title || f.name.replace(/\.[^.]+$/, ''), artist: tags.artist || 'Artiste inconnu',
        album: tags.album || '', cover: tags.cover || null, duration: null, url: '', licence: '',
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
  go('library');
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
  let src = t.url;
  if (prepared?.id === t.id) {
    src = prepared.url;
    prepared = null;
  } else if (lib.has(t.id)) {
    // iOS n'autorise la lecture que pendant l'appui : on débloque le lecteur avant d'attendre le fichier.
    if (!unlocked) { audio.src = SILENCE; audio.play().catch(() => {}); }
    const blob = await read('files', s => s.get(t.id));
    if (mine !== ticket) return;
    if (!blob) return toast('Ce fichier a disparu du téléphone. Supprime le titre puis retélécharge-le.');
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
  toast(lib.has(current().id) ? 'Ce fichier ne peut pas être lu sur ce téléphone.'
    : navigator.onLine ? 'Lecture impossible. Réessaie dans un instant.'
      : 'Pas de connexion. Les titres de ta poche restent écoutables.');
};
audio.onplay = audio.onpause = () => {
  const playing = !audio.paused;
  for (const b of document.querySelectorAll('[data-act=toggle]')) {
    b.innerHTML = icon(playing ? 'pause' : 'play');
    b.setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
};
let seeking = false;
audio.ontimeupdate = audio.ondurationchange = () => {
  const s = $('#seek'), d = audio.duration;
  if (!Number.isFinite(d)) return;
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

let tab = navigator.onLine ? 'discover' : 'library';
let section = 'all', openList = null, query = '', style = '', page = 1, found = null, album = null, searchTicket = 0;
let shown = []; // titres affichés dans la bibliothèque, dans l'ordre

const toggleBtn = cls => `<button class="icon ${cls}" data-act="toggle" aria-label="${audio.paused ? 'Lecture' : 'Pause'}">${icon(audio.paused ? 'play' : 'pause')}</button>`;

function row(t, i, where) {
  return `<li data-track="${esc(t.id)}" class="${current()?.id === t.id ? 'playing' : ''}">
    <button class="main" data-act="play" data-where="${where}" data-i="${i}">${where === 'lib' ? img(cover(t)) : ''}
      <span class="txt"><strong>${esc(t.title)}</strong><span>${esc(t.artist)}</span></span></button>
    ${where === 'lib'
    ? `<button class="icon" data-act="menu" data-id="${esc(t.id)}" aria-label="Options pour ${esc(t.title)}">${icon('more')}</button>`
    : `<span class="sub">${time(t.duration)}</span><span data-dl="${esc(t.id)}">${dlButton(t)}</span>`}
  </li>`;
}
const rows = (list, where) => `<ul class="rows">${list.map((t, i) => row(t, i, where)).join('')}</ul>`;
const empty = (title, text, btn = '') => `<div class="empty"><h2>${title}</h2><p>${text}</p><div class="btns">${btn}</div></div>`;

function results() {
  if (!found) return '<p class="sub" role="status">Recherche en cours…</p>';
  if (found.error) return empty('Pas de connexion au catalogue', 'La musique de ta poche reste écoutable. Pour découvrir de nouveaux titres, reconnecte-toi.',
    '<button class="btn" data-act="retry">Réessayer</button><button class="btn quiet" data-act="tab" data-tab="library">Ouvrir ma poche</button>');
  if (!found.albums.length) return empty('Aucun album trouvé', 'Le catalogue contient des artistes indépendants, pas les stars. Essaie un autre mot ou choisis un style.');
  return `<div class="grid">${found.albums.map(a => `<button data-act="album" data-id="${esc(a.identifier)}">
      ${img(`https://archive.org/services/img/${encodeURIComponent(a.identifier)}`)}
      <strong>${esc(first(a.title))}</strong><span>${esc(first(a.creator) || 'Artiste inconnu')}</span></button>`).join('')}</div>
    ${found.albums.length < found.total ? `<button class="btn quiet more" data-act="more">${found.loading ? 'Chargement…' : 'Voir plus d’albums'}</button>` : ''}`;
}
function renderDiscover() {
  view.innerHTML = `<h1>Découvrir</h1>
    <form class="search" role="search">${icon('search')}<input type="search" name="q" value="${esc(query)}" placeholder="Artiste, album ou ambiance" aria-label="Rechercher" enterkeyhint="search" autocomplete="off"></form>
    <div class="chips" role="group" aria-label="Styles">${STYLES.map(([n, v]) => `<button data-act="style" data-v="${v}" aria-pressed="${v === style}">${n}</button>`).join('')}</div>
    <div id="results">${results()}</div>`;
}
const showResults = () => { if (tab === 'discover') $('#results').innerHTML = results(); };

async function search(more = false) {
  const mine = ++searchTicket;
  page = more ? page + 1 : 1;
  if (more) found.loading = true; else found = null;
  showResults();
  try {
    const r = await searchAlbums(query, style, page);
    if (mine !== searchTicket) return;
    found = { total: r.total, albums: more ? [...found.albums, ...r.albums] : r.albums };
  } catch (e) {
    if (mine !== searchTicket) return;
    console.error(e);
    if (more) { page--; found.loading = false; toast('Chargement impossible. Vérifie ta connexion.'); } else found = { error: true };
  }
  showResults();
}

function renderLibrary() {
  const all = tracks(), pl = playlists.find(p => p.id === openList);
  let body;
  shown = [];
  if (section === 'lists' && !pl) {
    body = `${playlists.length ? `<ul class="rows">${playlists.map(p => {
      const items = p.ids.filter(id => lib.has(id));
      return `<li><button class="main" data-act="openlist" data-id="${p.id}">${img(items.length ? cover(lib.get(items[0])) : 'icon-192.png')}
        <span class="txt"><strong>${esc(p.name)}</strong><span>${items.length} titre${items.length > 1 ? 's' : ''}</span></span></button></li>`;
    }).join('')}</ul>` : empty('Aucune playlist', 'Crée ta première playlist, puis ajoute des titres depuis leur menu.')}
      <button class="btn" data-act="newlist">Créer une playlist</button>`;
  } else {
    shown = pl && section === 'lists' ? pl.ids.map(id => lib.get(id)).filter(Boolean) : section === 'fav' ? all.filter(t => t.fav) : all;
    body = shown.length
      ? `<div class="btns"><button class="btn" data-act="playall">${icon('play')}Tout lire</button><button class="btn quiet" data-act="shuffleall">${icon('shuffle')}Aléatoire</button></div>${rows(shown, 'lib')}`
      : section === 'fav' ? empty('Aucun favori', 'Touche le cœur pendant la lecture d’un titre pour le retrouver ici.')
        : section === 'lists' ? empty('Playlist vide', 'Ouvre le menu d’un titre de ta poche pour l’ajouter ici.')
          : empty('Ta poche est vide', 'Télécharge un album ou importe tes fichiers. Tu pourras ensuite les écouter sans connexion.',
            '<button class="btn" data-act="tab" data-tab="discover">Trouver de la musique</button><button class="btn quiet" data-act="import">Importer mes fichiers</button>');
    if (pl && section === 'lists') body += '<button class="btn quiet more" data-act="droplist">Supprimer la playlist</button>';
  }
  const chips = [['all', 'Titres'], ['fav', 'Favoris'], ['lists', 'Playlists']];
  view.innerHTML = `<div class="head">${pl && section === 'lists' ? `<button class="icon" data-act="closelist" aria-label="Retour aux playlists">${icon('back')}</button>` : ''}<h1>${pl && section === 'lists' ? esc(pl.name) : 'Ma poche'}</h1></div>
    <div class="chips" role="group" aria-label="Sections">${chips.map(([v, n]) => `<button data-act="section" data-v="${v}" aria-pressed="${v === section}">${n}</button>`).join('')}</div>${body}`;
}
function render() {
  tab === 'discover' ? renderDiscover() : renderLibrary();
  for (const b of document.querySelectorAll('nav [data-tab]')) b.toggleAttribute('aria-current', false), b.dataset.tab === tab && b.setAttribute('aria-current', 'page');
}
function go(t) {
  tab = t;
  render();
  scrollTo(0, 0);
  if (t === 'discover' && (!found || found.error)) search();
}

function showTrack() {
  const t = current();
  mini.hidden = false;
  mini.innerHTML = `<button class="open" data-act="full" aria-label="Ouvrir le lecteur : ${esc(t.title)}"><span class="slot">${img(cover(t))}</span>
    <span class="txt"><strong>${esc(t.title)}</strong><span>${esc(t.artist)}</span></span></button>${toggleBtn('')}
    <button class="icon" data-act="next" aria-label="Titre suivant">${icon('next')}</button>`;
  if (full.open) renderFull();
  for (const li of document.querySelectorAll('[data-track]')) li.classList.toggle('playing', li.dataset.track === t.id);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: t.album, artwork: [{ src: new URL(cover(t), location.href).href, sizes: '512x512' }],
    });
  }
}
function renderFull() {
  const t = current(), saved = lib.get(t.id);
  const reps = { off: 'désactivée', all: 'toute la liste', one: 'ce titre' };
  full.innerHTML = `<div class="top"><button class="icon" data-act="closefull" aria-label="Fermer le lecteur">${icon('close')}</button></div>
    <div class="art">${img(cover(t))}</div>
    <div class="pocket"><div class="in">
      <div class="title"><div><h2>${esc(t.title)}</h2><p>${esc(t.artist)}</p></div>
        ${saved ? `<button class="icon" data-act="fav" data-id="${esc(t.id)}" aria-pressed="${saved.fav}" aria-label="Favori">${icon('heart')}</button>` : `<span data-dl="${esc(t.id)}">${dlButton(t)}</span>`}</div>
      <input id="seek" type="range" min="0" max="${audio.duration || t.duration || 1}" step="any" value="${audio.currentTime}" aria-label="Position dans le titre">
      <div class="times"><span id="t0">${time(audio.currentTime)}</span><span id="t1">${time(audio.duration || t.duration)}</span></div>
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
async function openAlbum(id) {
  album = null;
  const mine = openAlbum.ticket = (openAlbum.ticket || 0) + 1;
  openSheet('<p class="sub" role="status">Ouverture de l’album…</p>');
  try {
    const a = await getAlbum(id);
    if (mine !== openAlbum.ticket || !sheet.open) return;
    album = a;
    openSheet(`<div class="album">${img(a.cover)}<div><h2>${esc(a.album)}</h2><p class="sub">${esc(a.artist)}</p></div></div>
      <div class="btns"><button class="btn" data-act="playalbum">${icon('play')}Écouter</button><button class="btn quiet" data-act="dlall">${icon('down')}Tout télécharger</button></div>
      ${rows(a.tracks, 'album')}
      ${/^https?:/.test(a.licence) ? `<p class="licence">Partagé librement par l’artiste. <a href="${esc(a.licence)}" target="_blank" rel="noopener">Lire la licence</a></p>` : ''}`);
  } catch (e) {
    console.error(e);
    if (mine === openAlbum.ticket && sheet.open) openSheet(empty('Album indisponible', 'Vérifie ta connexion puis réessaie.', `<button class="btn" data-act="album" data-id="${esc(id)}">Réessayer</button>`));
  }
}
function openMenu(id) {
  const t = lib.get(id), pl = section === 'lists' && openList;
  openSheet(`<h2>${esc(t.title)}</h2><p class="sub">${esc(t.artist)}</p><ul class="menu">
    <li><button data-act="fav" data-id="${esc(id)}">${t.fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}</button></li>
    ${playlists.filter(p => !p.ids.includes(id)).map(p => `<li><button data-act="addto" data-id="${esc(id)}" data-list="${p.id}">Ajouter à « ${esc(p.name)} »</button></li>`).join('')}
    <li><button data-act="newlist" data-id="${esc(id)}">Ajouter à une nouvelle playlist</button></li>
    ${pl ? `<li><button data-act="unlist" data-id="${esc(id)}">Retirer de cette playlist</button></li>` : ''}
    <li><button class="danger" data-act="remove" data-id="${esc(id)}">Supprimer du téléphone</button></li></ul>`);
}
const savePlaylist = p => write(['playlists'], s => s.put(p));

/* ---------- Actions ---------- */

const actions = {
  tab: d => { openList = null; go(d.tab); },
  import: () => $('#file').click(),
  style: d => { style = d.v; for (const b of view.querySelectorAll('[data-act=style]')) b.setAttribute('aria-pressed', b.dataset.v === style); search(); },
  retry: () => search(),
  more: () => { if (!found.loading) search(true); },
  album: d => openAlbum(d.id),
  closesheet: () => sheet.close(),
  play: d => playList(d.where === 'lib' ? shown : album.tracks, Number(d.i)),
  playalbum: () => playList(album.tracks, 0),
  playall: () => { shuffle = false; playList(shown, 0); },
  shuffleall: () => { shuffle = true; playList(shown, Math.floor(Math.random() * shown.length)); },
  download: d => { const t = [...(album?.tracks || []), ...queue].find(x => x.id === d.id); if (t) download(t); },
  dlall: async () => {
    const a = album;
    toast('Téléchargement lancé. Garde l’appli ouverte.');
    for (const t of a.tracks) if (!await download(t)) return;
    toast(`« ${a.album} » est dans ta poche.`);
  },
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
    if (tab === 'library') render();
  },
  menu: d => openMenu(d.id),
  section: d => { section = d.v; openList = null; render(); },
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
    sheet.close();
    render();
    toast('Titre supprimé.');
  },
};
function confirmed(button, label) {
  if (button.dataset.sure) return true;
  button.dataset.sure = 1;
  button.textContent = label;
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
  const data = new FormData(e.target);
  if (e.target.dataset.form === 'list') {
    const name = data.get('name').trim(), id = e.target.dataset.id;
    if (!name) return;
    const p = { id: `p${Date.now()}`, name, ids: id ? [id] : [] };
    await savePlaylist(p);
    playlists.push(p);
    sheet.close();
    if (tab === 'library') render();
    toast(`Playlist « ${name} » créée.`);
  } else {
    query = data.get('q');
    e.target.q.blur();
    search();
  }
});
full.addEventListener('input', e => { if (e.target.id === 'seek') { seeking = true; $('#t0').textContent = time(Number(e.target.value)); } });
full.addEventListener('change', e => { if (e.target.id === 'seek') { seeking = false; audio.currentTime = Number(e.target.value); } });
$('#file').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); };
document.addEventListener('error', e => { if (e.target.matches?.('img.cover') && !e.target.src.endsWith('icon-192.png')) e.target.src = 'icon-192.png'; }, true);

go(tab);
navigator.serviceWorker?.register('sw.js').catch(e => console.error(e));

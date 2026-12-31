// Paroles : lecture du texte (simple ou synchronisé, format LRC) et recherche sur LRCLIB.

const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

// Rend [{ at, text }] ; at vaut null quand le texte n'est pas synchronisé
export function parseLyrics(raw) {
  const rows = raw.replace(/\r\n?/g, '\n').split('\n');
  const shift = (Number(raw.match(/^\[offset:\s*([+-]?\d+)\s*\]/mi)?.[1]) || 0) / 1000;
  const timed = rows.some(row => row.match(STAMP)), lines = [];
  for (const row of rows) {
    const stamps = [...row.matchAll(STAMP)];
    const text = row.replace(STAMP, '').replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').replace(/\s+/g, ' ').trim();
    // Ligne ajoutée à la main, sans minutage : elle reste collée à la précédente
    if (timed && !stamps.length && text && !/^\[[a-z#]+:.*\]$/i.test(text)) lines.push({ at: lines.at(-1)?.at ?? 0, text });
    for (const [, m, s] of stamps) lines.push({ at: Math.max(0, m * 60 + Number(s.replace(':', '.')) - shift), text });
  }
  if (lines.length) return lines.sort((a, b) => a.at - b.at);
  return raw.trim() ? rows.map(text => ({ at: null, text: text.trim() })) : [];
}

// Ligne chantée à cet instant, -1 avant la première
export function lineAt(lines, now) {
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].at <= now) i++;
  return i;
}

const EXTRA = /\s*[([][^)\]]*\b(?:official|officiel|video|vidéo|audio|lyrics?|paroles|clip|visuali[sz]er|hd|4k|remaster(?:ed)?|feat|ft|featuring|prod)\b[^)\]]*[)\]]/gi;
const title = s => s.replace(EXTRA, '').replace(/\s+[|｜].*$/, '').replace(/\s+(?:feat|ft)\.?\s.*$/i, '').trim() || s;
const artist = s => s.replace(/\s*-\s*topic$|\s*vevo$/i, '').split(/\s*(?:[,;]|\s&\s|\s(?:feat|ft)\.?\s)\s*/i)[0].trim() || s;
const plain = s => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const alike = (a, b) => Boolean(a && b) && (a.includes(b) || b.includes(a));

// Choisit la bonne version : même titre, même artiste, durée la plus proche
export function pickLyrics(list, song) {
  const name = plain(title(song.title)), by = song.artist && plain(artist(song.artist));
  const same = list.map(x => ({ x, name: plain(title(x.trackName || '')), gap: song.length ? Math.abs(x.duration - song.length) : Infinity }))
    // Un titre seulement ressemblant peut être une autre chanson : la durée doit alors confirmer
    .filter(s => (s.name === name || (s.gap <= 3 && alike(s.name, name))) && (!by || alike(plain(s.x.artistName), by)))
    .sort((a, b) => (b.name === name) - (a.name === name) || a.gap - b.gap);
  const close = same.filter(s => s.gap <= 3); // au-delà, le texte défilerait en décalé
  const synced = close.find(s => s.x.syncedLyrics);
  if (synced) return synced.x.syncedLyrics;
  const text = (by ? same : close).find(s => s.x.plainLyrics); // sans artiste, seule la durée confirme la chanson
  return text ? text.x.plainLyrics : '';
}

export async function findLyrics(song) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
  const search = async (s, withArtist = true) => {
    const q = new URLSearchParams({ track_name: title(s.title) });
    if (s.artist && withArtist) q.set('artist_name', artist(s.artist));
    const r = await fetch(`https://lrclib.net/api/search?${q}`, { signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw Object.assign(new Error(`LRCLIB ${r.status}`), { busy: r.status === 429 || r.status >= 500 });
    return pickLyrics(await r.json(), s);
  };
  try {
    let text = await search(song);
    // « Artiste - Titre » dans le titre : l'artiste noté est souvent le nom d'une chaîne
    const cut = song.title.indexOf(' - ');
    if (!text && cut > 0) text = await search({ ...song, artist: song.title.slice(0, cut), title: song.title.slice(cut + 3) });
    if (!text && song.artist) text = await search(song, false); // nom d'artiste écrit autrement
    return text;
  } finally {
    clearTimeout(timer);
  }
}

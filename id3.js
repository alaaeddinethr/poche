// Lit titre, artiste, album, numéro de piste, paroles et pochette dans un MP3 (ID3v2), un M4A (achats iTunes) ou un FLAC.

const ENC = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'];
const clean = s => s.replace(/\0[\s\S]*$/, '').trim();
const latin = b => new TextDecoder('windows-1252').decode(b);
// Disque 2, piste 3 : 2003. Sert à remettre un album dans l'ordre.
const rank = (track, disc) => (parseInt(track, 10) ? (parseInt(disc, 10) || 1) * 1000 + parseInt(track, 10) : undefined);
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const synchsafe = (b, i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];
const bytes = async (file, from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());

function unsync(b) {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
}

function picture(b, v22) {
  let i = 1, type;
  if (v22) {
    type = latin(b.subarray(1, 4)) === 'PNG' ? 'image/png' : 'image/jpeg';
    i = 4;
  } else {
    while (i < b.length && b[i]) i++;
    type = latin(b.subarray(1, i)) || 'image/jpeg';
    i++;
  }
  i++; // type d'image
  const wide = b[0] === 1 || b[0] === 2;
  while (i < b.length && (b[i] || (wide && b[i + 1]))) i += wide ? 2 : 1;
  return new Blob([b.subarray(i + (wide ? 2 : 1))], { type });
}

// Encodage, langue sur 3 lettres, description, puis les paroles
function words(b) {
  const wide = b[0] === 1 || b[0] === 2;
  let i = 4;
  while (i < b.length && (b[i] || (wide && b[i + 1]))) i += wide ? 2 : 1;
  const d = b.subarray(i + (wide ? 2 : 1));
  return clean(new TextDecoder(b[0] === 1 && d[0] === 0xfe && d[1] === 0xff ? 'utf-16be' : ENC[b[0]] || 'utf-8').decode(d));
}

// Fin de la zone, remplissage ou début d'une autre information
const frameAt = (b, i) => i === b.length || (i < b.length && (b[i] === 0 ? !b[i + 1] && !b[i + 2] && !b[i + 3] : /^[A-Z][A-Z0-9]{3}$/.test(latin(b.subarray(i, i + 4)))));

async function readId3(file, head) {
  const version = head[3], flags = head[5];
  let b = await bytes(file, 10, 10 + synchsafe(head, 6));
  if (flags & 0x80 && version < 4) b = unsync(b);
  let i = 0;
  if (flags & 0x40) i = version === 4 ? synchsafe(b, 0) : u32(b, 0) + 4;
  const v22 = version === 2, header = v22 ? 6 : 10, out = {};
  let track, disc;
  while (i + header < b.length && b[i]) {
    const id = latin(b.subarray(i, i + (v22 ? 3 : 4)));
    let size = v22 ? (b[i + 3] << 16) | (b[i + 4] << 8) | b[i + 5] : u32(b, i + 4);
    // En v2.4 la taille est codée sur 7 bits, sauf dans des fichiers d'anciens iTunes : on garde celle qui tombe juste.
    if (version === 4 && (frameAt(b, i + 10 + synchsafe(b, i + 4)) || !frameAt(b, i + 10 + size))) size = synchsafe(b, i + 4);
    let data = b.subarray(i + header, i + header + size);
    if (version === 4) {
      if (b[i + 9] & 1) data = data.subarray(4);
      if (b[i + 9] & 2) data = unsync(data);
    }
    const enc = data[0] === 1 && data[1] === 0xfe && data[2] === 0xff ? 'utf-16be' : ENC[data[0]] || 'utf-8';
    const text = () => clean(new TextDecoder(enc).decode(data.subarray(1)));
    if (id === 'TIT2' || id === 'TT2') out.title = text();
    else if (id === 'TPE1' || id === 'TP1') out.artist = text();
    else if (id === 'TALB' || id === 'TAL') out.album = text();
    else if (id === 'TRCK' || id === 'TRK') track = text();
    else if (id === 'TPOS' || id === 'TPA') disc = text();
    else if ((id === 'APIC' || id === 'PIC') && !out.cover) out.cover = picture(data, v22);
    else if ((id === 'USLT' || id === 'ULT') && !out.lyrics) out.lyrics = words(data);
    i += header + size;
  }
  const no = rank(track, disc);
  return no ? { ...out, no } : out;
}

function* atoms(b, from = 0) {
  for (let i = from; i + 8 <= b.length;) {
    const size = u32(b, i);
    if (size < 8) return;
    yield [latin(b.subarray(i + 4, i + 8)), b.subarray(i + 8, i + size)];
    i += size;
  }
}
const child = (b, name, from) => {
  for (const [n, d] of atoms(b, from)) if (n === name) return d;
  return new Uint8Array();
};

async function readM4a(file) {
  const out = {};
  for (let pos = 0; pos + 8 <= file.size;) {
    const h = await bytes(file, pos, pos + 16);
    let size = u32(h, 0);
    if (size === 1) size = u32(h, 8) * 2 ** 32 + u32(h, 12);
    if (size < 8) break;
    if (latin(h.subarray(4, 8)) === 'moov') {
      const moov = await bytes(file, pos + 8, pos + size);
      const ilst = child(child(child(moov, 'udta'), 'meta').subarray(4), 'ilst');
      let track, disc;
      for (const [name, d] of atoms(ilst)) {
        const data = child(d, 'data'), value = data.subarray(8);
        const text = () => new TextDecoder().decode(value).trim();
        if (name === '©nam') out.title = text();
        else if (name === '©ART') out.artist = text();
        else if (name === '©alb') out.album = text();
        else if (name === '©lyr') out.lyrics = text();
        else if (name === 'trkn') track = value[3];
        else if (name === 'disk') disc = value[3];
        else if (name === 'covr') out.cover = new Blob([value], { type: data[3] === 14 ? 'image/png' : 'image/jpeg' });
      }
      const no = rank(track, disc);
      if (no) out.no = no;
      break;
    }
    pos += size;
  }
  return out;
}

async function readFlac(file) {
  const out = {}, info = {};
  for (let pos = 4, last = false; !last && pos + 4 <= file.size;) {
    const h = await bytes(file, pos, pos + 4), type = h[0] & 127, size = (h[1] << 16) | (h[2] << 8) | h[3];
    last = h[0] > 127;
    if (type === 4) {
      const b = await bytes(file, pos + 4, pos + 4 + size), v = new DataView(b.buffer);
      let i = 4 + v.getUint32(0, true);
      for (let n = v.getUint32(i, true), k = i + 4; n > 0 && k + 4 <= b.length; n--) {
        const len = v.getUint32(k, true), [, key, value] = new TextDecoder().decode(b.subarray(k + 4, k + 4 + len)).match(/^([^=]+)=([\s\S]*)$/) || [];
        if (key) info[key.toLowerCase()] ??= value.trim();
        k += 4 + len;
      }
    } else if (type === 6 && !out.cover) {
      const b = await bytes(file, pos + 4, pos + 4 + size);
      const mime = u32(b, 4), at = 8 + mime + 4 + u32(b, 8 + mime) + 16;
      out.cover = new Blob([b.subarray(at + 4, at + 4 + u32(b, at))], { type: latin(b.subarray(8, 8 + mime)) || 'image/jpeg' });
    }
    pos += 4 + size;
  }
  for (const k of ['title', 'artist', 'album']) if (info[k]) out[k] = info[k];
  const lyrics = info.syncedlyrics || info.lyrics || info.unsyncedlyrics;
  if (lyrics) out.lyrics = lyrics;
  const no = rank(info.tracknumber, info.discnumber);
  if (no) out.no = no;
  return out;
}

// Fichier sans infos : « 03 - Artiste - Titre.mp3 » en dit déjà beaucoup
export function fromName(name) {
  let s = name.replace(/\.[^.]+$/, '');
  if (!s.includes(' ')) s = s.replaceAll('_', ' ');
  s = s.replace(/^\d{1,3}\s*[-.]\s+/, '').trim() || s;
  const cut = s.indexOf(' - ');
  return cut > 0 && s.slice(cut + 3).trim() ? { artist: s.slice(0, cut).trim(), title: s.slice(cut + 3).trim() } : { title: s };
}

export async function readTags(file) {
  try {
    const head = await bytes(file, 0, 12);
    if (latin(head.subarray(0, 3)) === 'ID3') return await readId3(file, head);
    if (latin(head.subarray(0, 4)) === 'fLaC') return await readFlac(file);
    if (latin(head.subarray(4, 8)) === 'ftyp') return await readM4a(file);
  } catch (e) {
    console.warn('Infos illisibles dans', file.name, e);
  }
  return {};
}

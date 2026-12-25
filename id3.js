// Lit titre, artiste, album et pochette dans un MP3 (ID3v2) ou un M4A (achats iTunes).

const ENC = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'];
const clean = s => s.replace(/\0[\s\S]*$/, '').trim();
const latin = b => new TextDecoder('windows-1252').decode(b);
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

// Fin de la zone, remplissage ou début d'une autre information
const frameAt = (b, i) => i === b.length || (i < b.length && (b[i] === 0 ? !b[i + 1] && !b[i + 2] && !b[i + 3] : /^[A-Z][A-Z0-9]{3}$/.test(latin(b.subarray(i, i + 4)))));

async function readId3(file, head) {
  const version = head[3], flags = head[5];
  let b = await bytes(file, 10, 10 + synchsafe(head, 6));
  if (flags & 0x80 && version < 4) b = unsync(b);
  let i = 0;
  if (flags & 0x40) i = version === 4 ? synchsafe(b, 0) : u32(b, 0) + 4;
  const v22 = version === 2, header = v22 ? 6 : 10, out = {};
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
    const text = () => clean(new TextDecoder(ENC[data[0]] || 'utf-8').decode(data.subarray(1)));
    if (id === 'TIT2' || id === 'TT2') out.title = text();
    else if (id === 'TPE1' || id === 'TP1') out.artist = text();
    else if (id === 'TALB' || id === 'TAL') out.album = text();
    else if ((id === 'APIC' || id === 'PIC') && !out.cover) out.cover = picture(data, v22);
    i += header + size;
  }
  return out;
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
      for (const [name, d] of atoms(ilst)) {
        const data = child(d, 'data'), value = data.subarray(8);
        const text = () => new TextDecoder().decode(value).trim();
        if (name === '©nam') out.title = text();
        else if (name === '©ART') out.artist = text();
        else if (name === '©alb') out.album = text();
        else if (name === 'covr') out.cover = new Blob([value], { type: data[3] === 14 ? 'image/png' : 'image/jpeg' });
      }
      break;
    }
    pos += size;
  }
  return out;
}

export async function readTags(file) {
  try {
    const head = await bytes(file, 0, 12);
    if (latin(head.subarray(0, 3)) === 'ID3') return await readId3(file, head);
    if (latin(head.subarray(4, 8)) === 'ftyp') return await readM4a(file);
  } catch (e) {
    console.warn('Infos illisibles dans', file.name, e);
  }
  return {};
}

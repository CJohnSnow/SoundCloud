import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';

const empty = (status, source = '', message) => ({status, source, lines: [], ...(message && {message})});
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}]/gu, '');
const timeTag = /\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;

export function parseLyrics(synced = '', plain = '', source = '') {
  const raw = String(synced || plain || '').replace(/^\uFEFF/, '');
  const offset = Number(raw.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] ?? 0);
  const lines = [];
  const untimed = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const tags = [...rawLine.matchAll(timeTag)];
    const text = rawLine.replace(timeTag, '').trim();
    if (!text || /^\[[a-z][a-z\d]*:.*\]$/i.test(text) || /^\{.*\}$/.test(text)) continue;
    if (tags.length === 0) untimed.push({time: null, text});
    for (const [, minutes, seconds, fraction = ''] of tags) {
      const ms = (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0'));
      lines.push({time: Math.max(0, (ms - offset) / 1000), text});
    }
  }
  if (lines.length) {
    lines.sort((a, b) => a.time - b.time);
    const combined = [];
    for (const line of lines) {
      const previous = combined.at(-1);
      if (previous && previous.time === line.time) {
        if (!previous.text.split('\n').includes(line.text)) previous.text += '\n' + line.text;
      } else combined.push(line);
    }
    return {status: 'synced', source, lines: combined};
  }
  if (synced && plain) return parseLyrics('', plain, source);
  return untimed.length ? {status: 'plain', source, lines: untimed} : empty('missing');
}

async function request(url) {
  const response = await fetch(url, {headers: {'User-Agent': 'Soundfield/1.0 (desktop music player)'}, signal: AbortSignal.timeout(9000)});
  if (response.status === 404) { await response.body?.cancel(); return null; }
  if (!response.ok) { await response.body?.cancel(); throw new Error('歌词服务暂不可用。'); }
  return response.json();
}

async function fromNetease(id) {
  const url = new URL('https://music.163.com/api/song/lyric');
  url.search = new URLSearchParams({id, lv: '-1', kv: '-1', tv: '-1'});
  const item = await request(url);
  if (!item || item.uncollected || item.code === 404) return empty('missing');
  if (item.code !== 200) throw new Error('网易云音乐歌词服务暂不可用。');
  if (item.nolyric) return empty('instrumental', '网易云音乐');
  const result = parseLyrics(item.lrc?.lyric, '', '网易云音乐');
  if (result.lines.length === 1) {
    if (/^(?:纯音乐，请欣赏|纯音乐，请您欣赏|纯音乐)\s*[。.!！]?$/.test(result.lines[0].text)) return empty('instrumental', '网易云音乐');
    if (/^(?:暂无歌词|歌词暂缺)\s*[。.!！]?$/.test(result.lines[0].text)) return empty('missing');
  }
  return result;
}

function sameRecording(track, row) {
  if (normalize(track.title) !== normalize(row.trackName) || normalize(track.artist) !== normalize(row.artistName)) return false;
  if (track.duration > 0) return Number.isFinite(row.duration) && Math.abs(track.duration - row.duration) <= 3;
  return Boolean(normalize(track.album)) && normalize(track.album) === normalize(row.albumName);
}

async function fromLrclib(track) {
  if (!track.title || !track.artist || track.artist === '本地导入') return empty('missing');
  const url = new URL('https://lrclib.net/api/get');
  url.searchParams.set('track_name', track.title);
  url.searchParams.set('artist_name', track.artist);
  if (track.album) url.searchParams.set('album_name', track.album);
  if (track.duration > 0) url.searchParams.set('duration', String(Math.round(track.duration)));
  let item = await request(url);
  if (!item || !sameRecording(track, item)) {
    const search = new URL('https://lrclib.net/api/search');
    search.searchParams.set('track_name', track.title);
    search.searchParams.set('artist_name', track.artist);
    const list = await request(search);
    const matches = Array.isArray(list) ? list.filter(row => sameRecording(track, row)) : [];
    item = matches.find(row => normalize(track.album) && normalize(row.albumName) === normalize(track.album)) ??
      matches.sort((a, b) => Math.abs(a.duration - track.duration) - Math.abs(b.duration - track.duration))[0];
  }
  if (!item) return empty('missing');
  if (item.instrumental) return empty('instrumental', 'LRCLIB');
  return parseLyrics(item.syncedLyrics, item.plainLyrics, 'LRCLIB');
}

export function createLyricsService(cacheDir) {
  const pending = new Map();
  const successful = ['plain', 'synced', 'instrumental'];
  async function load(track, key) {
    const file = path.join(cacheDir, key + '.json');
    try {
      const cached = JSON.parse(await readFile(file, 'utf8'));
      if (successful.includes(cached.status) && Array.isArray(cached.lines)) return cached;
    } catch { /* A missing or interrupted cache entry can be repaired by a fresh lookup. */ }
    const netease = /^netease-(\d+)$/.exec(track.id);
    const sources = netease ? [() => fromNetease(netease[1]), () => fromLrclib(track)] : [() => fromLrclib(track)];
    let unavailable = false;
    for (const lookup of sources) {
      let result;
      try { result = await lookup(); } catch { unavailable = true; continue; }
      if (!successful.includes(result.status)) continue;
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await mkdir(cacheDir, {recursive: true});
        await writeFile(temp, JSON.stringify(result));
        await rename(temp, file);
      } catch { await rm(temp, {force: true}).catch(() => {}); }
      return result;
    }
    return unavailable ? empty('error', '', '暂时连不上歌词服务，请稍后重试。') : empty('missing');
  }
  return async track => {
    if (track.source === 'studio' || /^studio-\d+$/.test(track.id)) return empty('instrumental', 'Soundfield Studio');
    if (track.artist === '本地导入') {
      const filename = /^(.+?)\s+[-–—]\s+(.+)$/.exec(track.title || '');
      if (filename && track.duration > 0) {
        track = {...track, artist: filename[1].trim(), title: filename[2].trim(), album: ''};
      }
    }
    const key = createHash('sha256').update(JSON.stringify([track.id, track.title, track.artist, track.album, track.duration])).digest('hex');
    if (!pending.has(key)) pending.set(key, load(track, key).finally(() => pending.delete(key)));
    return pending.get(key);
  };
}

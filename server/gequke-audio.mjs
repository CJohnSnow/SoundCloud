import { setTimeout as delay } from 'node:timers/promises';
import { saveAudio, timeout } from './audio-file.mjs';

const site = 'https://www.gequke.com';

// Decode the text nodes in the site's server-rendered song table.
function plainText(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html.replace(/<[^>]*>/g, '').replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (original, name) => {
    if (name[0] !== '#') return entities[name.toLowerCase()] ?? original;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
  }).replace(/\s+/g, ' ').trim();
}

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{S}]/gu, '');
}

function artistSet(artist) {
  return artist.split(/\s*(?:[&、,，;/／＆]|\bfeat\.?\s+|\bfeaturing\s+)\s*/i)
    .map(normalize).filter(Boolean).sort().join('|');
}

export function matchingResults(html, track) {
  const title = normalize(track.title);
  const artist = normalize(track.artist);
  if (!title || !artist) return [];
  const matches = [];
  for (const [, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    const link = cells[1]?.[1].match(/<a\b[^>]*\bhref=["'](\/song\/\d+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!link || !cells[2]) continue;
    const candidateArtist = plainText(cells[2][1]);
    if (normalize(plainText(link[2])) === title &&
        (normalize(candidateArtist) === artist || artistSet(candidateArtist) === artistSet(track.artist))) {
      matches.push(site + link[1]);
    }
  }
  return [...new Set(matches)];
}

function responseError(status) {
  if (status === 429) return new Error('歌曲客请求过于频繁，请稍后重试。');
  if (status === 403) return new Error('音源服务暂时限制访问，请稍后重试。');
  return new Error('音源服务暂时不可用（HTTP ' + status + '）。');
}

async function siteRequest(path, options = {}, signal) {
  const url = new URL(path, site);
  const response = await fetch(url, {
    ...options,
    headers: { 'User-Agent': 'GequkeDesktop/1.0', ...options.headers },
    redirect: 'manual',
    signal: timeout(20_000, signal)
  });
  // The search form sends rejected keywords back to the homepage. A shorter query can still match.
  if (url.pathname === '/search' && response.status === 302 &&
      new URL(response.headers.get('location') || '/', site).href === site + '/') return response;
  if (!response.ok) {
    await response.body?.cancel();
    throw responseError(response.status);
  }
  return response;
}

async function search(keyword, signal) {
  const url = new URL('/search', site);
  url.searchParams.set('s', keyword);
  const load = async () => (await siteRequest(url, {}, signal)).text();
  let html = await load();
  if (!html.includes('正在搜索中')) return html;

  // A fresh keyword needs the same search submission as the public search form.
  const submit = async path => (await siteRequest(path, {
    method: 'POST', body: new URLSearchParams({ keyword }),
    headers: { Referer: url.href, Origin: site, 'X-Requested-With': 'XMLHttpRequest' }
  }, signal)).json();
  let state = await submit('/api/s');
  if (Number(state.code) === 2) {
    for (let i = 0; i < 12; i++) {
      await delay(3000, undefined, { signal });
      state = await submit('/api/query-map');
      if ([1, 403, 429].includes(Number(state.code))) break;
    }
  }
  if (Number(state.code) === 429) throw responseError(429);
  if (Number(state.code) !== 1) throw new Error('歌曲客搜索暂未完成，请稍后重试。');
  html = await load();
  if (html.includes('正在搜索中')) throw new Error('歌曲客搜索暂未完成，请稍后重试。');
  return html;
}

async function resolveMedia(sourceUrl, signal) {
  const page = await siteRequest(sourceUrl, {}, signal);
  const html = await page.text();
  const id = html.match(/window\.play_id\s*=\s*['"]([\w-]+)['"]/)?.[1];
  const type = html.match(/window\.mp3_type\s*=\s*['"]?(\d+)/)?.[1];
  if (type === '1') throw new Error('这首歌只提供网盘下载，可添加本地音频。');
  if (!id || !type) throw new Error('歌曲客详情页缺少播放信息。');

  // The public player obtains a short-lived URL for the current detail-page session.
  const cookies = page.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
  const response = await siteRequest('/api/music', {
    method: 'POST',
    body: new URLSearchParams({ id, type }),
    headers: {
      Referer: sourceUrl, Origin: site, Cookie: cookies,
      'X-Requested-With': 'http', 'X-Custom-Header': 'Key'
    }
  }, signal);
  const result = await response.json();
  const code = Number(result.code);
  if (code === 429 || code === 403) throw responseError(code);
  if (code !== 200 || !result.data?.url) throw new Error('歌曲客暂未提供这首歌的可用音源。');
  return new URL(result.data.url, site);
}

const mediaDomains = ['kuwo.cn', 'gequke.com', 'kugou.com', 'qq.com', 'music.tc.qq.com', '126.net', 'migu.cn'];
function allowedMedia(url) {
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.port &&
    mediaDomains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
}

export async function cacheGequke(track, cacheDir, {signal}) {
  if (!track.title?.trim() || !track.artist?.trim()) throw new Error('缺少歌名或歌手，无法匹配音源。');
  const leadArtist = track.artist.split(/\s+[/／]\s+/)[0];
  const queries = new Set([track.title + ' ' + leadArtist, track.title]
    .map(s => s.replace(/[/／%]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50)));
  let matches = [];
  for (const query of queries) {
    matches = matchingResults(await search(query, signal), track);
    if (matches.length) break;
  }
  if (!matches.length) throw new Error('歌曲客没有找到歌名和歌手均匹配的版本。');
  let lastError;
  for (const sourceUrl of matches.slice(0, 3)) {
    try {
      return await saveAudio(await resolveMedia(sourceUrl, signal), sourceUrl, track, cacheDir, {signal, allowedMedia});
    } catch (error) {
      if (signal?.aborted || /频繁|限制访问/.test(error.message) || error.code || error instanceof TypeError) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

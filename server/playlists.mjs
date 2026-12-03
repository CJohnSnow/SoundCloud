const names = { netease: '网易云音乐', qq: 'QQ 音乐' };
const homes = { netease: 'https://music.163.com/', qq: 'https://y.qq.com/' };
const neteaseHosts = new Set(['music.163.com', 'y.music.163.com', 'm.music.163.com', '163cn.tv']);
const qqHosts = new Set(['y.qq.com', 'i.y.qq.com', 'i2.y.qq.com', 'c.y.qq.com', 'c6.y.qq.com', 'c7.y.qq.com']);
const validId = /^[1-9]\d{0,14}$/;

function provider(url) {
  if (url.username || url.password || url.port || !['https:', 'http:'].includes(url.protocol)) return;
  if (neteaseHosts.has(url.hostname)) return 'netease';
  if (qqHosts.has(url.hostname)) return 'qq';
}

function playlistId(url, platform) {
  const route = url.hash.startsWith('#/') ? new URL(url.hash.slice(1), url.origin) : url;
  const path = route.pathname.replace(/\/+$/, '');
  if (platform === 'netease') {
    if (url.hostname === '163cn.tv') return;
    const direct = path.match(/\/(?:playlist|toplist)\/(\d+)(?:\.html)?$/i);
    if (direct) return direct[1];
    if (/\/(?:playlist|toplist)(?:\.html)?$/i.test(path)) return route.searchParams.get('id');
  } else {
    const direct = path.match(/\/(?:playlist|playsquare)\/(\d+)(?:\.html)?$/i);
    if (direct) return direct[1];
    if (/\/(?:taoge|playlist|playsquare)(?:\.html)?$|\/gedanv2\/index\.html$/i.test(path)) {
      return route.searchParams.get('id') || route.searchParams.get('disstid');
    }
  }
}

function isShortLink(url) {
  return (url.hostname === '163cn.tv' && /^\/[a-z0-9_-]+\/?$/i.test(url.pathname)) ||
    (qqHosts.has(url.hostname) && /^\/base\/fcgi-bin\/u\/?$/.test(url.pathname));
}

async function request(url, platform, redirect = 'error') {
  try {
    return await fetch(url, {
      headers: {
        Referer: homes[platform],
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      },
      redirect,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error(`连接${names[platform]}失败，请检查网络后重试。`);
  }
}

async function resolveInput(input) {
  const match = typeof input === 'string' && input.match(/https?:\/\/[^\s<>"'，。！？、；（(）】》]+/i);
  let url = match && URL.parse(match[0].replace(/[.)\]]+$/, '').replaceAll('&amp;', '&'));
  const platform = url && provider(url);
  if (!platform) throw new Error('请粘贴网易云音乐或 QQ 音乐的歌单分享链接。');
  for (let i = 0; i < 5; i++) {
    url.protocol = 'https:';
    const id = playlistId(url, platform);
    if (id && validId.test(id)) return { platform, id };
    if (!isShortLink(url)) throw new Error('请打开歌单，复制歌单页面的分享链接。');
    const res = await request(url, platform, 'manual');
    const location = res.headers.get('location');
    await res.body?.cancel();
    const target = location && URL.parse(location, url);
    if (res.status < 300 || res.status > 399 || !target || provider(target) !== platform) break;
    url = target;
  }
  throw new Error('歌单短链接无法解析，请重新分享歌单，或使用完整的歌单页面链接。');
}

async function getJson(url, platform) {
  const res = await request(url, platform);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${names[platform]}暂时无法提供歌单（HTTP ${res.status}）。`);
  }
  try { return await res.json(); }
  catch { throw new Error(`${names[platform]}返回的数据无法读取，请稍后重试。`); }
}

function coverUrl(value) {
  if (!value) return;
  const url = URL.parse(value);
  if (url && ['http:', 'https:'].includes(url.protocol)) {
    url.protocol = 'https:';
    return url.href;
  }
}

function text(value) {
  const entities = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&lt;': '<', '&gt;': '>' };
  return String(value ?? '').replace(/&(?:amp|quot|apos|lt|gt|#39);/g, x => entities[x]).trim();
}

function finishPlaylist(platform, id, title, cover, tracks, expected) {
  const result = { id: `${platform}-${id}`, title: text(title) || '未命名歌单', platform, cover: coverUrl(cover), tracks };
  if (expected > 0 && !tracks.length) {
    throw new Error(`${names[platform]}没有返回此歌单的曲目信息，请确认歌单已公开后重试。`);
  }
  if (tracks.length < expected) {
    result.warning = `已导入 ${tracks.length} / ${expected} 首，部分曲目信息暂时无法读取。可稍后重新导入。`;
  }
  return result;
}

function fromNetease(song) {
  return {
    id: `netease-${song.id}`,
    title: text(song.name),
    artist: (song.ar || []).map(a => text(a.name)).filter(Boolean).join(' / '),
    album: text(song.al?.name),
    duration: Math.round((Number(song.dt) || 0) / 1000),
    cover: coverUrl(song.al?.picUrl),
  };
}

async function netease(id) {
  const url = new URL('api/v6/playlist/detail', homes.netease);
  url.search = new URLSearchParams({ id, n: '150' });
  const { code, playlist } = await getJson(url, 'netease');
  if (code !== 200 || !playlist || playlist.privacy === 10) {
    throw new Error('无法读取网易云歌单，请确认歌单已公开且链接有效。');
  }
  const byId = new Map((playlist.tracks || []).filter(s => s.id && s.name).map(s => [String(s.id), s]));
  // Anonymous playlist detail often contains only ten songs, plus the complete ordered ID list.
  const ids = playlist.trackIds?.length ? [...new Set(playlist.trackIds.map(s => String(s.id)))] : [...byId.keys()];
  const missing = ids.filter(id => !byId.has(id) && validId.test(id));
  for (let offset = 0; offset < missing.length; offset += 80) {
    const details = new URL('api/v3/song/detail', homes.netease);
    const batch = missing.slice(offset, offset + 80).map(id => ({ id: Number(id) }));
    details.searchParams.set('c', JSON.stringify(batch));
    let data;
    try { data = await getJson(details, 'netease'); }
    catch (error) { if (!byId.size) throw error; break; }
    if (data.code !== 200 || !Array.isArray(data.songs)) break;
    for (const song of data.songs) if (song.id && song.name) byId.set(String(song.id), song);
  }
  const tracks = ids.filter(id => byId.has(id)).map(id => fromNetease(byId.get(id)));
  return finishPlaylist('netease', id, playlist.name, playlist.coverImgUrl, tracks, Math.max(ids.length, Number(playlist.trackCount) || 0));
}

async function qqPage(id, offset, size) {
  const url = new URL('https://u.y.qq.com/cgi-bin/musicu.fcg');
  url.searchParams.set('data', JSON.stringify({
    detail: {
      module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo',
      param: { disstid: Number(id), song_begin: offset, song_num: size, userinfo: 1, tag: 1 },
    },
    comm: { ct: 24, cv: 0 },
  }));
  const body = await getJson(url, 'qq');
  const page = body.detail?.data;
  if (body.code !== 0 || body.detail?.code !== 0 || page?.code !== 0 || !page.dirinfo || !Array.isArray(page.songlist)) {
    throw new Error('无法读取 QQ 音乐歌单，请确认歌单已公开且链接有效。');
  }
  return page;
}

function fromQQ(song) {
  const mid = song.album?.pmid || song.album?.mid;
  return {
    id: `qq-${song.id || song.mid}`,
    title: text(song.title || song.name),
    artist: (song.singer || []).map(s => text(s.name)).filter(Boolean).join(' / '),
    album: text(song.album?.name || song.album?.title),
    duration: Number(song.interval) || 0,
    cover: mid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${encodeURIComponent(mid)}.jpg` : undefined,
  };
}

async function qq(id) {
  const size = 100;
  const first = await qqPage(id, 0, size);
  const info = first.dirinfo;
  if (info.dir_show === 0) throw new Error('QQ 音乐歌单未公开，请检查分享设置。');
  const expected = Math.max(Number(first.total_song_num) || 0, Number(info.songnum) || 0, first.songlist.length);
  const songs = [...first.songlist];
  for (let offset = size; offset < expected; offset += size) {
    // song_begin counts catalog positions, including entries the service can omit.
    try { songs.push(...(await qqPage(id, offset, size)).songlist); }
    catch { break; }
  }
  const tracks = new Map();
  for (const song of songs) {
    if (!(song.id || song.mid) || !(song.title || song.name)) continue;
    const track = fromQQ(song);
    tracks.set(track.id, track);
  }
  return finishPlaylist('qq', id, info.title, info.picurl || info.picurl2, [...tracks.values()], expected);
}

export async function importPlaylist(input) {
  const { platform, id } = await resolveInput(input);
  return platform === 'netease' ? netease(id) : qq(id);
}

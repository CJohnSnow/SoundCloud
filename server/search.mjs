const limit = 16;
const maxQueries = 64;
const cacheTime = 15 * 60 * 1000;
const retryTime = 15 * 1000;
const providers = ["网易云音乐", "QQ 音乐"];
const validId = /^[1-9]\d{0,14}$/;
const validMid = /^[a-z0-9]{1,40}$/i;

function text(value) {
  if (typeof value !== "string") return "";
  const entities = { amp: "&", quot: '"', apos: "'", "#39": "'", lt: "<", gt: ">", nbsp: " " };
  return value.replace(/&(amp|quot|apos|#39|lt|gt|nbsp);/g, (_, name) => entities[name])
    .replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 400);
}

function coverURL(value) {
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port ||
      !url.hostname.endsWith(".music.126.net")) return;
  url.protocol = "https:";
  return url.href;
}

function fromRecord(item, source) {
  if (!item || typeof item !== "object") return;
  const qq = source === "qq";
  const numericId = qq ? item.songid : item.id;
  if (!validId.test(String(numericId)) || !["string", "number"].includes(typeof numericId)) return;
  const title = text(qq ? item.songname : item.name);
  const people = qq ? item.singer : item.ar;
  if (!title || !Array.isArray(people)) return;
  const artist = people.map(person => text(person?.name)).filter(Boolean).join(" / ");
  if (!artist) return;
  const seconds = Number(qq ? item.interval : item.dt / 1000);
  const track = {
    id: source + "-" + numericId, source, title, artist,
    album: text(qq ? item.albumname : item.al?.name),
    duration: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0,
  };
  if (qq) {
    if (typeof item.songmid === "string" && validMid.test(item.songmid)) track.mid = item.songmid;
    if (typeof item.albummid === "string" && validMid.test(item.albummid)) {
      track.cover = "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + item.albummid + ".jpg";
    }
  } else {
    const cover = coverURL(item.al?.picUrl);
    if (cover) track.cover = cover;
  }
  return track;
}

async function queryProvider(query, source, fetchImpl, signal) {
  const qq = source === "qq";
  const url = new URL(qq ? "https://c.y.qq.com/soso/fcgi-bin/client_search_cp" : "https://music.163.com/api/cloudsearch/pc");
  url.search = new URLSearchParams(qq
    ? { w: query, format: "json", p: "1", n: String(limit) }
    : { s: query, type: "1", offset: "0", limit: String(limit) });
  const deadline = AbortSignal.timeout(6500);
  const response = await fetchImpl(url, {
    headers: { Referer: qq ? "https://y.qq.com/" : "https://music.163.com/" },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("曲库连接失败。");
  }
  const json = await response.json();
  const collection = qq ? json?.data?.song : json?.result;
  const rows = qq ? collection?.list : collection?.songs;
  const count = qq ? collection?.totalnum : collection?.songCount;
  if (json?.code !== (qq ? 0 : 200) || (!Array.isArray(rows) && Number(count ?? -1) !== 0)) {
    throw new Error("曲库未能返回搜索结果。");
  }
  return (rows || []).slice(0, limit).map(row => fromRecord(row, source)).filter(Boolean);
}

// Keep each provider's IDs and ranking. Separate releases and recordings can share every display label.
function combine(groups) {
  const tracks = new Map();
  for (let i = 0; i < limit; i++) {
    for (const group of groups) {
      const item = group[i];
      if (item && !tracks.has(item.id)) tracks.set(item.id, item);
    }
  }
  return [...tracks.values()];
}

export function createCatalogSearch({ fetchImpl = fetch, now = Date.now } = {}) {
  const queries = new Map();
  const recentTracks = new Map();

  function prune() {
    const time = now();
    for (const [key, item] of queries) if (item.expires <= time) queries.delete(key);
    for (const [id, item] of recentTracks) if (item.expires <= time) recentTracks.delete(id);
  }

  return {
    async search(input, { signal } = {}) {
      signal?.throwIfAborted();
      if (typeof input !== "string" || input.length > 160) {
        throw Object.assign(new Error("搜索词最多可输入 160 个字符。"), { status: 400 });
      }
      const query = input.normalize("NFKC").trim().replace(/\s+/g, " ");
      if (!query) return { tracks: [] };
      prune();
      const key = query.toLowerCase();
      const cached = queries.get(key);
      if (cached) {
        // Recently used results survive eviction when a user navigates back through search history.
        queries.delete(key);
        queries.set(key, cached);
        return structuredClone(cached.result);
      }
      const results = await Promise.allSettled([
        queryProvider(query, "netease", fetchImpl, signal),
        queryProvider(query, "qq", fetchImpl, signal),
      ]);
      signal?.throwIfAborted();
      const missing = providers.filter((_, i) => results[i].status === "rejected");
      if (missing.length === providers.length) {
        throw Object.assign(new Error("暂时无法连接网易云音乐和 QQ 音乐，请稍后重试。"), { status: 503 });
      }
      const groups = results.map(result => result.status === "fulfilled" ? result.value : []);
      const result = { tracks: combine(groups) };
      if (missing.length) result.warning = missing.join("、") + " 暂时无法连接。";
      const time = now();
      for (const track of result.tracks) {
        const previous = recentTracks.get(track.id)?.track;
        if (previous) {
          for (const field of ["cover", "album", "duration", "mid"]) {
            if (!track[field] && previous[field]) track[field] = previous[field];
          }
        }
        recentTracks.delete(track.id);
        recentTracks.set(track.id, { track, expires: time + cacheTime });
      }
      while (recentTracks.size > maxQueries * limit * 4) recentTracks.delete(recentTracks.keys().next().value);
      queries.delete(key);
      queries.set(key, { result, expires: time + (missing.length ? retryTime : cacheTime) });
      while (queries.size > maxQueries) queries.delete(queries.keys().next().value);
      return structuredClone(result);
    },
    get(id) {
      if (typeof id !== "string" || !/^(?:netease|qq)-[1-9]\d{0,14}$/.test(id)) return;
      prune();
      const item = recentTracks.get(id);
      if (item) return { ...item.track };
    },
  };
}

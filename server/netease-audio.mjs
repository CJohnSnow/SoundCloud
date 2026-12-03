const origin = "https://music.163.com";
const unavailable = "网易云音乐暂未提供这首歌的公开完整音源。";

async function getJson(path, params, signal) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(params);
  const res = await fetch(url, {
    headers: { Referer: origin + "/" },
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
      : AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`网易云音乐暂时无法访问（HTTP ${res.status}）。`);
  }
  const body = await res.json();
  if (body?.code !== 200) throw new Error("网易云音乐暂时无法读取音源信息。");
  return body;
}

function normalize(text) {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function sameDuration(seconds, expected) {
  return (
    seconds > 0 &&
    (!expected ||
      Math.abs(seconds - expected) <= Math.min(6, Math.max(2, expected * 0.02)))
  );
}

async function candidateIds(track, signal) {
  const imported = /^netease-([1-9]\d{0,14})$/.exec(track.id);
  if (imported) return [Number(imported[1])];
  if (
    !track.id?.startsWith("qq-") ||
    !track.title ||
    !track.artist ||
    !track.duration
  )
    throw new Error(unavailable);
  const artists = track.artist.split(" / ").map(normalize).sort().join("|");
  const body = await getJson(
    "/api/search/get/web",
    {
      s: track.title + " " + track.artist.split(" / ")[0],
      type: "1",
      limit: "20",
      offset: "0",
    },
    signal,
  );
  const songs = (body.result?.songs || []).filter(
    (song) =>
      Number.isSafeInteger(song.id) &&
      song.id > 0 &&
      normalize(song.name) === normalize(track.title) &&
      (song.artists || [])
        .map((a) => normalize(a.name))
        .sort()
        .join("|") === artists &&
      sameDuration(song.duration / 1000, track.duration),
  );
  const album = normalize(track.album);
  songs.sort(
    (a, b) =>
      Number(normalize(b.album?.name) === album) -
      Number(normalize(a.album?.name) === album),
  );
  return [...new Set(songs.map((song) => song.id))];
}

export async function resolveNetease(track, { signal } = {}) {
  const ids = await candidateIds(track, signal);
  if (!ids.length)
    throw new Error("网易云音乐未找到歌名、歌手和时长均相符的版本。");
  const body = await getJson(
    "/api/song/enhance/player/url/v1",
    {
      ids: JSON.stringify(ids),
      level: "standard",
      encodeType: "mp3",
    },
    signal,
  );
  let reason = unavailable;
  for (const id of ids) {
    const item = body.data?.find((song) => song.id === id);
    if (!item) continue;
    if (
      item.freeTrialInfo ||
      item.freeTimeTrialPrivilege?.userConsumable ||
      item.freeTrialPrivilege?.userConsumable
    ) {
      reason = "网易云音乐仅提供试听。";
      continue;
    }
    if (item.code !== 200 || !item.url) {
      if (item.code === -110) reason = "网易云音乐未向未登录用户提供完整播放。";
      continue;
    }
    if (
      item.level !== "standard" ||
      !(item.size > 0) ||
      !sameDuration(item.time / 1000, track.duration)
    ) {
      reason = "网易云音乐返回的录音与歌单时长不符。";
      continue;
    }
    const url = URL.parse(item.url);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.endsWith(".music.126.net")
    )
      continue;
    url.protocol = "https:";
    return {
      url,
      sourceUrl: origin + "/song?id=" + id,
      duration: item.time / 1000,
      size: item.size,
    };
  }
  throw new Error(reason);
}

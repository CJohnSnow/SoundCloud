import { timeout } from "./audio-file.mjs";

function clean(value) {
  return String(value ?? "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;|(?:\\+u0026)/gi, "&")
    .replace(/&apos;|&#39;/gi, "'")
    .normalize("NFKC")
    .toLowerCase();
}

function normalize(value) {
  return clean(value).replace(/[\p{P}\p{Z}\p{S}]/gu, "");
}

function artists(value) {
  return clean(value)
    .split(/\s*(?:[/&,、，;；]|\bfeat\.?\s+)\s*/i)
    .map(normalize)
    .filter(Boolean)
    .sort()
    .join("|");
}

function isStandardDownload(item) {
  const rights = item.payInfo;
  // Download and play masks apply to the quality tiers. Request only the public 128 kbps edition.
  return (
    rights &&
    String(rights.cannotDownload) === "0" &&
    String(rights.cannotOnlinePlay) === "0" &&
    String(rights.feeType?.album) === "0" &&
    String(rights.feeType?.song) === "0" &&
    /^[01]000$/.test(String(rights.download)) &&
    /^[01]000$/.test(String(rights.play))
  );
}

function compatible(track, item) {
  if (!/^MUSIC_\d+$/.test(item.MUSICRID) || !isStandardDownload(item))
    return false;
  if (normalize(item.SONGNAME) !== normalize(track.title)) return false;
  if (
    normalize(item.ARTIST) !== normalize(track.artist) &&
    artists(item.ARTIST) !== artists(track.artist)
  )
    return false;
  const duration = Number(item.DURATION);
  if (
    !(duration > 0) ||
    (track.duration > 0 &&
      Math.abs(duration - track.duration) > Math.max(5, track.duration * 0.025))
  )
    return false;
  const specialEdition = /\blive\b|演唱会|现场版|\bkaraoke\b|伴奏/i;
  return (
    !specialEdition.test(item.ALBUM) ||
    specialEdition.test(track.title + " " + (track.album ?? ""))
  );
}

export function isAdditionalMediaURL(value) {
  const url = URL.parse(value);
  return Boolean(
    url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname.endsWith(".kuwo.cn") &&
      /\.mp3$/i.test(url.pathname),
  );
}

async function catalog(keyword, options) {
  const url = new URL("https://search.kuwo.cn/r.s");
  url.search = new URLSearchParams({
    all: keyword,
    ft: "music",
    client: "kt",
    cluster: "0",
    rn: "50",
    rformat: "json",
    encoding: "utf8",
    vipver: "MUSIC_8.0.3.1",
    mobi: "1",
  });
  const response = await options.fetchImpl(url, {
    redirect: "error",
    signal: timeout(6500, options.signal),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("酷我音乐暂时无法查询曲库。");
  }
  const data = await response.json();
  return Array.isArray(data.abslist) ? data.abslist : [];
}

async function standardRecording(item, { signal, fetchImpl }) {
  const id = item.MUSICRID.slice(6);
  const sourceUrl = "https://www.kuwo.cn/play_detail/" + id;
  const request = new URL("https://antiserver.kuwo.cn/anti.s");
  request.search = new URLSearchParams({
    rid: item.MUSICRID,
    response: "res",
    type: "convert_url",
    format: "mp3",
    br: "128kmp3",
  });
  const redirect = await fetchImpl(request, {
    redirect: "manual",
    signal: timeout(4500, signal),
  });
  await redirect.body?.cancel();
  const url = URL.parse(redirect.headers.get("location"));
  if (
    ![301, 302, 303, 307, 308].includes(redirect.status) ||
    !isAdditionalMediaURL(url)
  )
    return null;

  // The CDN can return a short announcement instead of the recording. Confirm its length before downloading.
  const head = await fetchImpl(url, {
    method: "HEAD",
    redirect: "error",
    signal: timeout(4500, signal),
  });
  const size = Number(head.headers.get("content-length"));
  const duration = Number(item.DURATION);
  if (
    !head.ok ||
    !Number.isSafeInteger(size) ||
    size < duration * 16000 * 0.85 ||
    size > duration * 16000 * 1.25 + 1024 * 1024
  )
    return null;
  return { url, sourceUrl, provider: "酷我音乐", duration, size };
}

export async function resolveAdditional(
  track,
  { signal, fetchImpl = fetch } = {},
) {
  if (!normalize(track.title) || !normalize(track.artist))
    throw new Error("酷我音乐匹配需要歌名和歌手。");
  const primary = track.artist.split(/\s*[/、&]\s*/)[0];
  const queries = new Set([track.title + " " + primary, track.title]);
  const tried = new Set();
  const options = { signal, fetchImpl };
  for (const query of queries) {
    const rows = (await catalog(query, options)).filter((item) =>
      compatible(track, item),
    );
    const album = normalize(track.album);
    rows.sort((a, b) => {
      const albumOrder =
        (album && normalize(b.ALBUM) === album ? 1 : 0) -
        (album && normalize(a.ALBUM) === album ? 1 : 0);
      const freeOrder =
        (String(b.payInfo.download) === "0000" ? 1 : 0) -
        (String(a.payInfo.download) === "0000" ? 1 : 0);
      return (
        albumOrder ||
        freeOrder ||
        (track.duration > 0
          ? Math.abs(a.DURATION - track.duration) -
            Math.abs(b.DURATION - track.duration)
          : 0)
      );
    });
    for (const item of rows) {
      if (tried.has(item.MUSICRID)) continue;
      tried.add(item.MUSICRID);
      try {
        const result = await standardRecording(item, options);
        if (result) return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof TypeError) && error.name !== "TimeoutError")
          throw error;
      }
      if (tried.size >= 4) break;
    }
    if (tried.size >= 4) break;
  }
  throw new Error("酷我音乐暂未提供与歌名、歌手及时长匹配的完整标准音质下载。");
}

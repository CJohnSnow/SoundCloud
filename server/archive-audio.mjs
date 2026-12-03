const origin = "https://archive.org";
const idPattern = /^[a-z0-9][a-z0-9_.-]{0,199}$/i;
const audioFormat =
  /^(?:(?:VBR|\d+Kbps) MP3|MP3|MPEG Audio|FLAC|Apple Lossless Audio|AAC|WAVE|Ogg Vorbis)$/i;
const albumAliases = {
  "+": "plus",
  "÷": "divide",
  "×": "multiply",
  "=": "equals",
  "−": "subtract",
};

function normalized(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function seconds(value) {
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(String(value))) return 0;
  return String(value)
    .split(":")
    .reduce((sum, digit) => sum * 60 + Number(digit), 0);
}

function restricted(value) {
  return !!value && !["false", "0", "no"].includes(String(value).toLowerCase());
}

export function isArchiveMediaURL(value) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password
  )
    return false;
  if (url.hostname === "archive.org")
    return /^\/download\/[a-z\d][\w.-]*\/.+/i.test(url.pathname);
  return (
    /^(?:ia|dn)\d+(?:\.[a-z]{2,4})?\.archive\.org$/i.test(url.hostname) &&
    /^\/\d+\/items\/[a-z\d][\w.-]*\/.+/i.test(url.pathname)
  );
}

function findRecording(item, track, id) {
  const meta = item?.metadata;
  if (
    meta?.identifier !== id ||
    meta.mediatype !== "audio" ||
    restricted(item.is_dark) ||
    restricted(meta["access-restricted-item"]) ||
    restricted(meta["no-download"]) ||
    restricted(item["is_collection"]) ||
    restricted(meta.private)
  )
    return;
  const artist = normalized(track.artist);
  for (const file of Array.isArray(item.files) ? item.files : []) {
    if (
      restricted(file.private) ||
      file.source !== "original" ||
      !audioFormat.test(file.format) ||
      !file.name ||
      normalized(file.title) !== normalized(track.title) ||
      normalized(file.artist) !== artist
    )
      continue;
    const duration = seconds(file.length);
    if (
      !(duration > 0) ||
      Math.abs(duration - track.duration) >
        Math.min(4, Math.max(1.5, track.duration * 0.015))
    )
      continue;
    if (!Number.isSafeInteger(Number(file.size)) || Number(file.size) < 1024)
      continue;
    const parts = file.name.split("/");
    if (
      !parts.every(
        (part) => part && part !== "." && part !== ".." && !part.includes("\\"),
      )
    )
      continue;
    const url = new URL(
      "/download/" + id + "/" + parts.map(encodeURIComponent).join("/"),
      origin,
    );
    return {
      url,
      sourceUrl: origin + "/details/" + id,
      provider: "Internet Archive",
      duration,
      size: Number(file.size),
    };
  }
}

function rank(doc, track) {
  const title = normalized(doc.title);
  const creator = normalized(doc.creator);
  const artist = normalized(track.artist);
  const song = normalized(track.title);
  const album = normalized(track.album).replace(
    /\s*\((?:deluxe|expanded|special)[^)]*\)\s*$/,
    "",
  );
  let score = title === song ? 9 : 0;
  if (creator === artist) score += 3;
  if (album && (title === album || title === albumAliases[album])) score += 8;
  if (title.includes(artist) && title.includes(song)) score += 5;
  if (creator && creator !== artist) score -= 3;
  return score;
}

export async function resolveArchive(
  track,
  { signal, fetchImpl = fetch } = {},
) {
  if (!track?.title || !track.artist || !(track.duration > 0))
    throw new Error("档案检索需要歌名、歌手和录音时长。");
  const timeout = AbortSignal.timeout(15000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  async function read(url) {
    const res = await fetchImpl(url, { signal: deadline, redirect: "error" });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error("档案目录暂时不可用。");
    }
    return res.json();
  }
  // Album entries rarely index their individual track names. Inspect only plausible item metadata.
  const phrase = (value) =>
    '"' +
    String(value)
      .replace(/[\\"\u0000-\u001f]/g, " ")
      .slice(0, 170) +
    '"';
  const song = phrase(track.title);
  const artist = phrase(track.artist.split(" / ")[0]);
  const sections = [`title:${song}`];
  const album = normalized(track.album).replace(
    /\s*\((?:deluxe|expanded|special)[^)]*\)\s*$/,
    "",
  );
  if (albumAliases[album]) {
    sections.push(
      `creator:${artist}`,
      `(title:${phrase(albumAliases[album])} AND title:${artist})`,
    );
  } else if (album && /[\p{L}\p{N}]/u.test(album)) {
    sections.push(
      `(title:${phrase(album)} AND (creator:${artist} OR title:${artist}))`,
    );
  }
  const url = new URL("/advancedsearch.php", origin);
  url.search = new URLSearchParams({
    q: `mediatype:audio AND (${sections.join(" OR ")}) AND NOT access-restricted-item:true`,
    "fl[]": "identifier,title,creator",
    rows: "40",
    output: "json",
  });
  const results = await read(url);
  const docs = (results?.response?.docs || [])
    .filter((doc) => idPattern.test(doc.identifier))
    .map((doc) => ({ id: doc.identifier, rank: rank(doc, track) }))
    .filter((doc) => doc.rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 6);
  for (let i = 0; i < docs.length; i += 3) {
    const candidates = await Promise.allSettled(
      docs
        .slice(i, i + 3)
        .map(async ({ id }) =>
          findRecording(
            await read(new URL("/metadata/" + id, origin)),
            track,
            id,
          ),
        ),
    );
    deadline.throwIfAborted();
    for (const result of candidates)
      if (result.status === "fulfilled" && result.value) return result.value;
  }
  throw new Error("Internet Archive 未找到曲名、歌手和时长一致的公开音频。");
}

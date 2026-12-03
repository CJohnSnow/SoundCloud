// Audius search supplies signed downloads and content-node mirrors for tracks the artist makes downloadable.
const cdnHost =
  /^(?:val\d+\.open-audio-validator\.com|v\.monophonic\.digital|audius-content-\d+\.figment\.io|cn\d+\.mainnet\.audiusindex\.org|audius-creator-\d+\.theblueprint\.xyz)$/i;

export function isOpenAudioMediaURL(value) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port
  )
    return false;
  if (cdnHost.test(url.hostname))
    return /^\/tracks\/cidstream\/[a-z0-9]+$/i.test(url.pathname);
  // The monophonic node serves originals through its own Cloudflare R2 bucket.
  return (
    url.hostname ===
      "validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com" &&
    /^\/[a-z0-9]{5}\/bae[a-z0-9]+$/i.test(url.pathname)
  );
}

function normalize(value = "") {
  return String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\p{S}]/gu, "");
}

function matches(track, result) {
  if (
    result.is_downloadable !== true ||
    result.is_download_gated !== false ||
    result.download_conditions ||
    !result.access?.download ||
    !result.is_available ||
    result.is_unlisted ||
    result.is_delete ||
    result.stem_of ||
    result.cover_original_artist ||
    result.cover_original_song_title
  )
    return false;
  const artist = normalize(track.artist);
  const name = normalize(track.title);
  if (!artist || !name || normalize(result.user?.name) !== artist) return false;
  // Some artists include their name before an explicit dash in their upload title.
  const parts = String(result.title || "").split(/\s+[-–—]\s+/);
  if (parts.length > 1 && normalize(parts[0]) === artist) parts.shift();
  if (normalize(parts.join(" ")) !== name || !(result.duration > 0))
    return false;
  return (
    !(track.duration > 0) || Math.abs(track.duration - result.duration) <= 4
  );
}

function downloadURL(result) {
  const url = URL.parse(result.download?.url);
  if (!url || !url.searchParams.has("signature")) return null;
  const mirrors = [url.origin, ...(result.download.mirrors || [])]
    .map((origin) => URL.parse(url.pathname + url.search, origin))
    .filter(isOpenAudioMediaURL);
  // Prefer the public validator cluster for large original files.
  return (
    mirrors.find((node) =>
      node.hostname.endsWith(".open-audio-validator.com"),
    ) ??
    mirrors.find((node) => node.hostname === "v.monophonic.digital") ??
    mirrors[0] ??
    null
  );
}

export async function resolveOpenAudio(track, { signal } = {}) {
  if (!track?.title || !track?.artist)
    throw new Error("Audius 匹配需要曲名和艺人。");
  const url = new URL("https://api.audius.co/v1/tracks/search");
  url.search = new URLSearchParams({
    query: track.title,
    only_downloadable: "true",
    limit: "50",
    app_name: "Soundfield",
  });
  const deadline = AbortSignal.timeout(10_000);
  let data;
  try {
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("HTTP " + response.status);
    }
    ({ data } = await response.json());
  } catch (cause) {
    signal?.throwIfAborted();
    throw new Error("Audius 暂时无法访问，请稍后重试。", { cause });
  }
  for (const result of Array.isArray(data) ? data : []) {
    if (!matches(track, result)) continue;
    const file = downloadURL(result);
    const page = URL.parse(result.permalink, "https://audius.co");
    if (
      file &&
      page?.origin === "https://audius.co" &&
      /^\/[^/]+\/[^/]+$/.test(page.pathname)
    ) {
      return { url: file, sourceUrl: page.href, provider: "Audius" };
    }
  }
  throw new Error("Audius 没有与曲名、艺人和版本相符的公开下载。");
}

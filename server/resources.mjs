import { resolveNetease } from "./netease-audio.mjs";
import {
  resolveAdditional,
  isAdditionalMediaURL,
} from "./additional-audio.mjs";
import { resolveOpenAudio, isOpenAudioMediaURL } from "./open-audio.mjs";
import { resolveArchive, isArchiveMediaURL } from "./archive-audio.mjs";
import { archiveFetch } from "./archive-fetch.mjs";
import { cacheGequke } from "./gequke-audio.mjs";
import { saveAudio, timeout } from "./audio-file.mjs";

const active = new Map();

function resolvedSource(name, resolve, allowedMedia, fetchImpl) {
  return {
    name,
    async cache(track, cacheDir, { signal }) {
      const result = await resolve(track, {
        signal: timeout(28_000, signal),
        fetchImpl,
      });
      return saveAudio(result.url, result.sourceUrl, track, cacheDir, {
        signal,
        size: result.size,
        allowedMedia,
        fetchImpl,
      });
    },
  };
}

const sources = [
  resolvedSource(
    "网易云音乐",
    resolveNetease,
    (url) =>
      url.protocol === "https:" && url.hostname.endsWith(".music.126.net"),
  ),
  { name: "歌曲客", cache: cacheGequke },
  resolvedSource("酷我音乐", resolveAdditional, isAdditionalMediaURL),
  resolvedSource(
    "Internet Archive",
    resolveArchive,
    isArchiveMediaURL,
    archiveFetch,
  ),
  resolvedSource("Audius", resolveOpenAudio, isOpenAudioMediaURL),
];

function failureReason(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError")
    return "连接超时，可稍后重试。";
  if (error instanceof TypeError || error instanceof SyntaxError)
    return "暂时无法读取音源，请稍后重试。";
  return error?.message || "暂未找到对应音频。";
}

function localFailure(error) {
  return ["ENOSPC", "EACCES", "EPERM", "EROFS", "EIO", "ENOTDIR"].includes(
    error?.code,
  );
}

export async function cacheFromSources(
  track,
  cacheDir,
  providers,
  { signal, onSource } = {},
) {
  if (!track.title?.trim() || !track.artist?.trim())
    throw new Error("缺少歌名或歌手，无法匹配音源。");
  const attempts = [];
  for (const provider of providers) {
    signal?.throwIfAborted();
    onSource?.(provider.name);
    try {
      const result = await provider.cache(track, cacheDir, { signal });
      return { ...result, provider: provider.name };
    } catch (error) {
      signal?.throwIfAborted();
      if (localFailure(error))
        throw new Error("无法写入本地音频，请检查磁盘空间和资料库权限。", {
          cause: error,
        });
      attempts.push({ provider: provider.name, reason: failureReason(error) });
    }
  }
  throw Object.assign(
    new Error(
      "已尝试 " + attempts.length + " 个音源，暂未取得匹配的完整录音。",
    ),
    { attempts },
  );
}

export async function cacheResource(track, cacheDir, options = {}) {
  const key = JSON.stringify([cacheDir, track.id, track.title, track.artist]);
  if (active.has(key)) return active.get(key);
  const job = cacheFromSources(track, cacheDir, sources, options).finally(() =>
    active.delete(key),
  );
  active.set(key, job);
  return job;
}

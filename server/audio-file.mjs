import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const maxAudioBytes = 192 * 1024 * 1024;

export function timeout(ms, signal) {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([deadline, signal]) : deadline;
}

async function mediaResponse(url, sourceUrl, signal, allowedMedia, fetchImpl) {
  for (let hop = 0; hop < 5; hop++) {
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !allowedMedia(url)
    ) {
      throw new Error("音源返回了无法识别的下载地址。");
    }
    const response = await fetchImpl(url, {
      headers: { Referer: sourceUrl, "Accept-Encoding": "identity" },
      redirect: "manual",
      signal,
    });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status))
      throw new Error("音频下载失败（HTTP " + response.status + "）。");
    const location = response.headers.get("location");
    if (!location) throw new Error("音源跳转地址已失效。");
    url = new URL(location, url);
  }
  throw new Error("音源跳转次数过多，请稍后重试。");
}

function audioExtension(bytes) {
  if (bytes.toString("ascii", 0, 3) === "ID3") return "mp3";
  if (bytes.toString("ascii", 0, 4) === "fLaC") return "flac";
  if (bytes.toString("ascii", 4, 8) === "ftyp") return "m4a";
  if (bytes.toString("ascii", 0, 4) === "OggS") return "ogg";
  if (
    bytes.toString("ascii", 0, 4) === "FORM" &&
    ["AIFF", "AIFC"].includes(bytes.toString("ascii", 8, 12))
  )
    return "aiff";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE"
  )
    return "wav";
  if (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)
    return (bytes[1] & 6) === 0 ? "aac" : "mp3";
  throw new Error("音源返回的文件无法识别为音频。");
}

async function fileExtension(file) {
  const handle = await open(file);
  try {
    const bytes = Buffer.alloc(16);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return audioExtension(bytes.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

// Shell chooses a property handler using the file extension. Its duration unit is 100 ns.
const windowsDurationScript = [
  "$ErrorActionPreference = 'Stop'",
  "$shell = New-Object -ComObject Shell.Application",
  "$file = $env:SOUNDFIELD_MEDIA_FILE",
  "$folder = $shell.NameSpace([IO.Path]::GetDirectoryName($file))",
  "$item = $folder.ParseName([IO.Path]::GetFileName($file))",
  "[Console]::Write([uint64]($item.ExtendedProperty('System.Media.Duration')))",
].join("; ");

export async function readAudioDuration(file) {
  let duration;
  try {
    if (process.platform === "win32") {
      const powershell = join(
        process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe",
      );
      const { stdout } = await execFileAsync(
        powershell,
        ["-NoProfile", "-NonInteractive", "-STA", "-Command", windowsDurationScript],
        {
          env: { ...process.env, SOUNDFIELD_MEDIA_FILE: resolve(file) },
          timeout: 15_000,
          windowsHide: true,
        },
      );
      duration = Number(stdout.trim()) / 10_000_000;
    } else if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("/usr/bin/afinfo", [file], {
        timeout: 12_000,
        env: { ...process.env, LC_ALL: "C" },
      });
      duration = Number(stdout.match(/estimated duration:\s*([\d.]+)/i)?.[1]);
    } else {
      await fileExtension(file);
      return null;
    }
  } catch (cause) {
    throw new Error("系统无法读取音频，请选择可播放的音乐文件。", { cause });
  }
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("音频文件缺少有效时长。");
  return duration;
}

export async function saveAudio(
  url,
  sourceUrl,
  track,
  cacheDir,
  { signal, allowedMedia, size, fetchImpl = fetch },
) {
  await mkdir(cacheDir, { recursive: true });
  const key = randomUUID();
  let temporary = join(cacheDir, "." + key + ".part");
  try {
    const deadline = timeout(120_000, signal);
    const media = await mediaResponse(
      new URL(url),
      sourceUrl,
      deadline,
      allowedMedia,
      fetchImpl,
    );
    const declared = Number(media.headers.get("content-length"));
    if (declared > maxAudioBytes) {
      await media.body.cancel();
      throw new Error("音源文件过大。");
    }
    let received = 0;
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > maxAudioBytes)
          return callback(new Error("音源文件过大。"));
        callback(null, chunk);
      },
    });
    await pipeline(
      media.body,
      meter,
      createWriteStream(temporary, { flags: "wx" }),
      { signal: deadline },
    );
    if (
      received < 1024 ||
      (declared > 0 && received !== declared) ||
      (size > 0 && received !== size)
    )
      throw new Error("音源下载不完整，请重试。");
    const extension = await fileExtension(temporary);
    if (process.platform === "win32") {
      const named = temporary + "." + extension;
      await rename(temporary, named);
      temporary = named;
    }
    const duration = await readAudioDuration(temporary);
    const expected = Number(track.duration);
    if (
      duration !== null && expected > 0 &&
      Math.abs(expected - duration) > Math.max(3, Math.min(10, expected * 0.025))
    )
      throw new Error("音源时长与歌单不符，可能为试听片段或其他版本。");
    // Re-caching a track must leave older files still used by other tracks intact.
    const path = join(cacheDir, key + "." + extension);
    await rename(temporary, path);
    return { path, sourceUrl };
  } finally {
    await rm(temporary, { force: true });
  }
}

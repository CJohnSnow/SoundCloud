import { lstatSync, unlinkSync } from "node:fs";
import { managedAudioPath } from "./managed-audio.mjs";

const error = (message, status) => Object.assign(new Error(message), { status });

function withoutCache(track) {
  const {
    path, audio, sourceUrl, audioProvider, matchingSource, linked, error, attempts,
    ...metadata
  } = track;
  return { ...metadata, status: "uncached" };
}

function fileKey(file) {
  return file && (["darwin", "win32"].includes(process.platform)
    ? file.normalize("NFC").toLowerCase()
    : file);
}

// A durable intent records the old metadata before unlink. If the process stops,
// the directory entry tells us whether the irreversible step actually happened.
export function recoverCacheRemoval(db, cacheDir) {
  const id = db.removingCache;
  if (!id) return;
  const track = db.tracks[id];
  const file = managedAudioPath(cacheDir, track);
  if (file && !lstatSync(file, { throwIfNoEntry: false }))
    db.tracks[id] = withoutCache(track);
  delete db.removingCache;
}

export function deleteCache(db, cacheDir, id, save) {
  if (typeof id !== "string" || !Object.hasOwn(db.tracks, id))
    throw error("这首歌曲没有可删除的缓存文件。", 404);
  const track = db.tracks[id];
  if (track.status === "uncached") return;
  const file = managedAudioPath(cacheDir, track);
  if (!file) throw error("当前没有可删除的缓存，请刷新后再试。", 409);

  const key = fileKey(file);
  const shared = Object.entries(db.tracks).some(([otherId, other]) =>
    otherId !== id && fileKey(managedAudioPath(cacheDir, other)) === key);
  if (!shared) {
    db.removingCache = id;
    try {
      save();
    } finally {
      delete db.removingCache;
    }
    try {
      unlinkSync(file);
    } catch (cause) {
      if (cause.code !== "ENOENT")
        throw error("无法删除缓存文件，请关闭占用它的程序并检查文件权限后重试。", 409);
    }
  }

  db.tracks[id] = withoutCache(track);
  try {
    save();
  } catch (cause) {
    if (shared) db.tracks[id] = track;
    throw cause;
  }
}

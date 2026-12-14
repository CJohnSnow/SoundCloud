import http from "node:http";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tracks as studioTracks } from "../public/catalog.mjs";
import { importPlaylist } from "./playlists.mjs";
import { readAudioDuration } from "./audio-file.mjs";
import { deleteCache, recoverCacheRemoval } from "./delete-cache.mjs";
import { cacheResource } from "./resources.mjs";
import { revealCachedAudio } from "./reveal-cache.mjs";
import { createCatalogSearch } from "./search.mjs";
import { createLyricsService } from "./lyrics.mjs";
import { editBatch, editPlaylist, mergeImport } from "./user-playlists.mjs";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const dataDir =
  process.env.SOUNDFIELD_DATA ||
  (process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "Soundfield")
    : path.join(homedir(), "Library/Application Support/Soundfield"));
const cacheDir = path.join(dataDir, "Audio");
mkdirSync(cacheDir, { recursive: true });
const dbFile = path.join(dataDir, "library.json");
const defaults = {
  tracks: {},
  playlists: {},
  favorites: [],
  recent: [],
  prefs: { volume: 0.68, selected: "studio-0" },
};
const stored = existsSync(dbFile)
  ? JSON.parse(readFileSync(dbFile, "utf8"))
  : {};
const db = {
  ...defaults,
  ...stored,
  prefs: { ...defaults.prefs, ...stored.prefs },
};
const save = () => {
  writeFileSync(dbFile + ".tmp", JSON.stringify(db));
  renameSync(dbFile + ".tmp", dbFile);
};
const error = (message, status = 400) =>
  Object.assign(new Error(message), { status });
const studio = new Map(studioTracks.map((t) => [t.id, t]));
const catalog = createCatalogSearch();
const lyricsFor = createLyricsService(path.join(dataDir, "Lyrics"));

function findTrack(id) {
  if (typeof id !== "string" || id.length > 160) return;
  if (Object.hasOwn(db.tracks, id)) return db.tracks[id];
  return studio.get(id) || catalog.get(id);
}
function requireTrack(id) {
  const t = findTrack(id);
  if (!t) throw error("这首歌已不在搜索结果中，请重新搜索。", 404);
  return t;
}
function remember(t) {
  if (!studio.has(t.id) && !Object.hasOwn(db.tracks, t.id)) {
    db.tracks[t.id] = { ...t, status: "online" };
  }
}
function publicTrack({ path: audioFile, ...track }) {
  if (audioFile && track.status === "ready")
    track.audio = "/audio/" + encodeURIComponent(track.id);
  return track;
}
const queue = [];
const queuedIds = new Set();
let working = false;
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".aiff": "audio/aiff",
};
function library() {
  return {
    playlists: Object.values(db.playlists),
    tracks: Object.values(db.tracks).map(publicTrack),
    favorites: db.favorites,
    recent: db.recent,
    prefs: db.prefs,
  };
}
function json(res, code, value) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
}
async function body(req, maxBytes = 32768) {
  if (Number(req.headers["content-length"]) > maxBytes)
    throw error("提交的数据过大。", 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBytes) throw error("提交的数据过大。", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw error("无法读取提交的信息。");
  }
}
async function drain() {
  if (working) return;
  working = true;
  try {
    while (queue.length) {
      const id = queue.shift(),
        t = db.tracks[id];
      queuedIds.delete(id);
      if (!t || t.status !== "queued") continue;
      t.status = "matching";
      t.error = "";
      save();
      try {
        const hit = await cacheResource(t, cacheDir, {
          onSource(name) {
            t.matchingSource = name;
          },
        });
        t.path = path.basename(hit.path);
        t.sourceUrl = hit.sourceUrl;
        t.audioProvider = hit.provider;
        t.status = "ready";
      } catch (e) {
        t.status = "failed";
        t.error = e.message || "音源暂不可用，请稍后重试。";
        if (e.attempts) t.attempts = e.attempts;
      }
      delete t.matchingSource;
      save();
      if (queue.length) await new Promise((r) => setTimeout(r, 700));
    }
  } finally {
    working = false;
  }
}
function enqueue(id, priority = false) {
  const t = db.tracks[id];
  if (!t || t.source === "local" || ["ready", "matching"].includes(t.status))
    return;
  if (queuedIds.has(id)) {
    if (!priority) return;
    queue.splice(queue.indexOf(id), 1);
  }
  delete t.attempts;
  delete t.matchingSource;
  t.status = "queued";
  t.error = "";
  queuedIds.add(id);
  priority ? queue.unshift(id) : queue.push(id);
}
function savePlaylistTracks(tracks) {
  for (const track of tracks) {
    remember(track);
    if (db.tracks[track.id]?.status === "online") enqueue(track.id);
  }
  save();
  if (queue.length) setImmediate(drain);
}

function localPath(t) {
  return path.join(cacheDir, path.basename(t.path));
}
recoverCacheRemoval(db, cacheDir);
for (const t of Object.values(db.tracks)) {
  // An older or transferred library can contain an absolute Windows or macOS path.
  if (t.path) t.path = path.win32.basename(t.path);
  if (t.status === "ready" && (!t.path || !existsSync(localPath(t)))) {
    t.status = "failed";
    t.error = "本地音频文件已移走。";
  }
  if (["pending", "matching", "queued"].includes(t.status)) {
    t.status = "pending";
    enqueue(t.id);
  }
}
function streamFile(req, res, file) {
  if (!existsSync(file) || !statSync(file).isFile())
    throw error("文件不存在。", 404);
  const size = statSync(file).size;
  const headers = {
    "Content-Type":
      mime[path.extname(file).toLowerCase()] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  };
  let start = 0,
    end = size - 1,
    code = 200;
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { "Content-Range": "bytes */" + size });
      res.end();
      return;
    }
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": "bytes */" + size });
      res.end();
      return;
    }
    headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    code = 206;
  }
  const sendBody = req.method !== "HEAD" && size > 0;
  // An accepted range request keeps its open handle if another client deletes the file.
  const stream = sendBody ? createReadStream(file, { fd: openSync(file, "r"), start, end }) : null;
  res.writeHead(code, { ...headers, "Content-Length": end - start + 1 });
  if (!stream) return res.end();
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}
async function upload(req, url) {
  const name = path.basename(url.searchParams.get("name") || ""),
    ext = path.extname(name).toLowerCase();
  const linkId = url.searchParams.get("track");
  function checkTarget() {
    if (!linkId) return;
    const t = db.tracks[linkId];
    if (!t || !["netease", "qq", "local"].includes(t.source))
      throw error("未找到要关联的歌曲。", 404);
    if (!["failed", "uncached"].includes(t.status))
      throw error("这首歌曲的状态已更新，请刷新后再试。", 409);
  }
  checkTarget();
  if (!mime[ext]?.startsWith("audio/"))
    throw error("请选择 MP3、M4A、FLAC、AAC、OGG、AIFF 或 WAV 文件。");
  const limit = 300 * 1024 * 1024;
  let bytes = 0;
  const audioKey = "local-" + randomUUID(),
    id = linkId || audioKey,
    file = path.join(cacheDir, audioKey + ext),
    temp = path.join(cacheDir, "." + audioKey + ".part" + ext);
  let duration;
  try {
    await pipeline(
      req,
      new Transform({
        transform(chunk, encoding, done) {
          bytes += chunk.length;
          done(
            bytes > limit ? error("单个文件上限为 300 MB。", 413) : null,
            chunk,
          );
        },
      }),
      createWriteStream(temp, { flags: "wx" }),
    );
    if (!bytes) throw error("音频文件为空。");
    const measured = await readAudioDuration(temp);
    const seconds = measured ?? Number(url.searchParams.get("duration"));
    duration = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
    checkTarget();
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  if (linkId) {
    delete db.tracks[id].attempts;
    Object.assign(db.tracks[id], {
      duration,
      status: "ready",
      path: path.basename(file),
      linked: true,
      error: "",
    });
  } else
    db.tracks[id] = {
      id,
      title: name.slice(0, -ext.length),
      artist: "本地导入",
      album: "本地音乐",
      duration,
      source: "local",
      status: "ready",
      path: path.basename(file),
    };
  save();
  return id;
}
const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || "";
    if (
      host !== "127.0.0.1:" + server.address().port &&
      host !== "localhost:" + server.address().port
    )
      throw error("仅支持本机访问。", 403);
    const origin = "http://" + host,
      url = new URL(req.url, origin),
      p = url.pathname;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (
        (req.headers.origin && req.headers.origin !== origin) ||
        req.headers["x-soundfield"] !== "1"
      )
        throw error("请求来源无效。", 403);
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    if (req.method === "GET" && p === "/api/library")
      return json(res, 200, library());
    if (req.method === "GET" && p === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q || q.length > 120) throw error("请输入 1 到 120 个字符的搜索词。");
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      const result = await catalog.search(q, { signal: controller.signal });
      if (!res.destroyed) json(res, 200, result);
      return;
    }
    if (req.method === "GET" && p === "/api/track")
      return json(
        res,
        200,
        publicTrack(requireTrack(url.searchParams.get("id"))),
      );
    if (req.method === "GET" && p === "/api/lyrics") {
      const track = requireTrack(url.searchParams.get("id"));
      return json(res, 200, await lyricsFor(track));
    }
    if (req.method === "POST" && p === "/api/batch") {
      const payload = await body(req, 2 * 1024 * 1024);
      const { result, tracks } = editBatch(db, payload, requireTrack);
      savePlaylistTracks(tracks);
      return json(res, 200, result);
    }
    if (req.method === "POST" && p === "/api/playlists") {
      const payload = await body(req);
      const adding = ["create", "add"].includes(payload.action);
      const track =
        adding && payload.trackId ? requireTrack(payload.trackId) : null;
      const list = editPlaylist(db, payload);
      savePlaylistTracks(track ? [track] : []);
      return json(res, 200, { id: list.id });
    }
    if (req.method === "POST" && p === "/api/import") {
      const { input } = await body(req);
      if (typeof input !== "string" || input.length > 3000)
        throw error("请粘贴有效的歌单分享链接。");
      const result = await importPlaylist(input);
      if (res.destroyed) return;
      const { tracks, ...info } = result;
      for (const t of tracks) {
        const old = db.tracks[t.id];
        if (old) {
          // Reimports may omit credits or artwork supplied by a more complete earlier response.
          for (const field of [
            "title",
            "artist",
            "album",
            "cover",
            "duration",
          ]) {
            if (
              !t[field] ||
              (field === "duration" && old.linked && old.duration > 0)
            ) {
              delete t[field];
            }
          }
        }
        db.tracks[t.id] = Object.assign(old || {}, t, {
          source: result.platform,
          status: old?.status || "pending",
        });
        if (["pending", "online"].includes(db.tracks[t.id].status))
          enqueue(t.id);
      }
      db.playlists[result.id] = mergeImport(
        db.playlists[result.id],
        { ...info, importedAt: Date.now() },
        tracks.map((t) => t.id),
      );
      save();
      setImmediate(drain);
      return json(res, 200, { id: result.id, warning: result.warning });
    }
    if (req.method === "POST" && p === "/api/local")
      return json(res, 201, { id: await upload(req, url) });
    if (req.method === "POST" && p === "/api/actions") {
      const { action, id, value } = await body(req);
      if (action === "delete-cache") {
        deleteCache(db, cacheDir, id, save);
        return json(res, 200, { ok: true });
      }
      if (action === "reveal-cache") {
        const track = typeof id === "string" && Object.hasOwn(db.tracks, id) ? db.tracks[id] : null;
        await revealCachedAudio(cacheDir, track);
        return json(res, 200, { ok: true });
      }
      if (["favorite", "played", "cache"].includes(action)) {
        const track = requireTrack(id);
        if (action !== "favorite" || value) remember(track);
      }
      switch (action) {
        case "favorite":
          db.favorites = db.favorites.filter((s) => s !== id);
          if (value) db.favorites.unshift(id);
          break;
        case "played":
          db.recent = [id, ...db.recent.filter((s) => s !== id)].slice(0, 150);
          db.prefs.selected = id;
          break;
        case "cache":
          enqueue(id, true);
          setImmediate(drain);
          break;
        case "retry":
          for (const t of Object.values(db.tracks))
            if (t.status === "failed") enqueue(t.id);
          setImmediate(drain);
          break;
        case "volume":
          db.prefs.volume = Math.min(1, Math.max(0, Number(value) || 0));
          break;
        default:
          throw error("不支持的操作。");
      }
      save();
      return json(res, 200, { ok: true });
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      throw error("不支持的请求。", 405);
    if (p.startsWith("/audio/")) {
      const t = db.tracks[decodeURIComponent(p.slice(7))];
      if (!t?.path || t.status !== "ready") throw error("音频尚未下载。", 404);
      return streamFile(req, res, localPath(t));
    }
    const file = path.resolve(
      publicDir,
      "." + decodeURIComponent(p === "/" ? "/index.html" : p),
    );
    if (!file.startsWith(publicDir)) throw error("访问路径无效。", 403);
    return streamFile(req, res, file);
  } catch (e) {
    if (res.destroyed) return;
    if (!res.headersSent)
      json(res, e.status || 400, { error: e.message || "操作失败。" });
    else res.destroy();
  }
});
server.on("error", (e) => {
  console.error(e.message);
  process.exit(1);
});
server.listen(Number(process.env.PORT ?? 4288), "127.0.0.1", () => {
  console.log("http://127.0.0.1:" + server.address().port);
  void drain();
});

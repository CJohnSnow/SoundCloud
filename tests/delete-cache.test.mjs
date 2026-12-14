import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { deleteCache, recoverCacheRemoval } from "../server/delete-cache.mjs";
import { saveAudio } from "../server/audio-file.mjs";

const recording = readFileSync(new URL("../public/music/studio-0.m4a", import.meta.url));

test("重新下载时保留其他歌曲仍在使用的旧版缓存路径", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-recache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const id = "qq-123", url = "https://example.com/sample";
  const shared = join(dir, createHash("sha256").update(id).digest("hex") + ".m4a");
  writeFileSync(shared, "older copy");
  const hit = await saveAudio(url, url, { id, duration: 97 }, dir, {
    allowedMedia: () => true, fetchImpl: async () => new Response(recording),
  });
  assert.notEqual(hit.path, shared);
  assert.equal(readFileSync(shared, "utf8"), "older copy");
  assert.deepEqual(readFileSync(hit.path), recording);
});

test("删除缓存只影响此曲的副本，保留共享文件、歌单和原始音频，并可恢复播放", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-remove-"));
  const cache = join(dir, "Audio");
  mkdirSync(cache);
  const original = join(dir, "我的原曲.m4a");
  writeFileSync(original, recording);
  const id = "netease-100", otherId = "qq-100", local = "local-test";
  const filename = "shared.m4a";
  writeFileSync(join(cache, filename), recording);
  writeFileSync(join(cache, "local.m4a"), recording);
  const song = {
    title: "Song 100", artist: "Performer", album: "Record", duration: 97,
    source: "netease", status: "ready", path: filename, audioProvider: "网易云音乐",
    sourceUrl: "https://example.com/song", cover: "https://example.com/cover.jpg",
  };
  const ids = [id, otherId, local];
  writeFileSync(join(dir, "library.json"), JSON.stringify({
    tracks: {
      [id]: { ...song, id },
      [otherId]: { ...song, id: otherId, source: "qq" },
      [local]: { ...song, source: "local", path: "local.m4a", id: local },
    },
    playlists: { list: { id: "list", tracks: ids } }, favorites: ids, recent: ids,
  }));
  let server, base;
  async function start() {
    server = spawn(process.execPath, [
      "--import", new URL("./fixtures/catalog-services.mjs", import.meta.url).href,
      fileURLToPath(new URL("../server/index.mjs", import.meta.url)),
    ], { env: { ...process.env, SOUNDFIELD_DATA: dir, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    const lines = createInterface({ input: server.stdout });
    try { [base] = await once(lines, "line", { signal: AbortSignal.timeout(5000) }); }
    finally { lines.close(); }
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const done = once(server, "exit");
    server.kill();
    await done;
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const get = async (path) => (await fetch(base + path)).json();
  const action = (action, id) => fetch(base + "/api/actions", {
    method: "POST", headers: { "x-soundfield": "1" }, body: JSON.stringify({ action, id }),
  });
  await start();
  assert.equal((await action("delete-cache", "studio-0")).status, 404);
  assert.equal((await action("delete-cache", id)).status, 200);
  assert.equal(existsSync(join(cache, filename)), true);
  assert.equal((await fetch(base + "/audio/" + id)).status, 404);
  assert.equal((await fetch(base + "/audio/" + otherId, { method: "HEAD" })).status, 200);
  const playing = await fetch(base + "/audio/" + otherId);
  const duplicates = await Promise.all([action("delete-cache", otherId), action("delete-cache", otherId)]);
  assert.ok(duplicates.every((r) => r.ok));
  assert.equal(existsSync(join(cache, filename)), false);
  assert.deepEqual(Buffer.from(await playing.arrayBuffer()), recording);
  assert.equal((await action("delete-cache", local)).status, 200);
  assert.equal(existsSync(join(cache, "local.m4a")), false);
  await stop();
  await start();
  const library = await get("/api/library");
  assert.deepEqual(library.playlists[0].tracks, ids);
  assert.deepEqual(library.favorites, ids);
  assert.deepEqual(library.recent, ids);
  for (const track of library.tracks) {
    assert.equal(track.status, "uncached");
    assert.equal(track.title, song.title);
    assert.equal(track.cover, song.cover);
    for (const field of ["sourceUrl", "audioProvider", "audio", "path", "linked"])
      assert.equal(Object.hasOwn(track, field), false);
  }
  assert.equal((await action("cache", id)).status, 200);
  const deadline = Date.now() + 25_000;
  let track;
  do {
    track = await get("/api/track?id=" + id);
    if (["ready", "failed"].includes(track.status)) break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(track.status, "ready", track.error);
  const relink = await fetch(base + "/api/local?name=reselected.m4a&track=" + local, {
    method: "POST", headers: { "x-soundfield": "1" }, body: readFileSync(original),
  });
  assert.equal(relink.status, 201);
  assert.equal((await relink.json()).id, local);
  assert.equal((await get("/api/track?id=" + local)).status, "ready");
  assert.deepEqual(readFileSync(original), recording);
});

test("删除失败、写盘失败和意外中断时，记录与文件保持一致", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-remove-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const song = { id: "abc", path: "song.m4a", status: "ready" };
  const db = { tracks: { abc: song } };
  const file = join(dir, song.path);
  writeFileSync(file, recording);
  const diskFailure = () => { throw new Error("disk full"); };
  assert.throws(() => deleteCache(db, dir, song.id, diskFailure), /disk full/);
  assert.ok(existsSync(file));
  assert.deepEqual(db, { tracks: { abc: song } });

  // Simulate restarting after the deletion intent was saved but before unlink.
  db.removingCache = song.id;
  recoverCacheRemoval(db, dir);
  assert.deepEqual(db, { tracks: { abc: song } });

  let durable;
  function saveOnce() {
    if (durable) diskFailure();
    durable = structuredClone(db);
  }
  assert.throws(() => deleteCache(db, dir, song.id, saveOnce), /disk full/);
  assert.equal(existsSync(file), false);
  recoverCacheRemoval(durable, dir);
  assert.deepEqual(durable, { tracks: { abc: { id: "abc", status: "uncached" } } });

  // A directory masquerading as audio must survive even when it is empty.
  db.tracks.abc = song;
  mkdirSync(file);
  assert.throws(() => deleteCache(db, dir, song.id, () => {}), { status: 409 });
  assert.ok(existsSync(file));
  assert.deepEqual(db, { tracks: { abc: song } });
});

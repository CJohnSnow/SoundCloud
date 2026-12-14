import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

test("catalog tracks, playlists, lyrics and cached audio survive restart; reimport preserves local edits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-catalog-flow-"));
  const oldId = "netease-100";
  await writeFile(
    join(dir, "library.json"),
    JSON.stringify({
      tracks: {
        [oldId]: {
          id: oldId,
          title: "Song 100",
          artist: "Performer",
          source: "netease",
          status: "pending",
          duration: 97,
        },
      },
      prefs: { volume: 0.3 },
    }),
  );
  let server, base;
  async function start(offline = false) {
    server = spawn(
      process.execPath,
      [
        "--import",
        new URL("./fixtures/catalog-services.mjs", import.meta.url).href,
        fileURLToPath(new URL("../server/index.mjs", import.meta.url)),
      ],
      {
        env: {
          ...process.env,
          SOUNDFIELD_DATA: dir,
          PORT: "0",
          SF_TEST_OFFLINE: offline ? "1" : "",
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const lines = createInterface({ input: server.stdout });
    try {
      [base] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
    } finally {
      lines.close();
    }
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null)
      return;
    const done = once(server, "exit");
    server.kill();
    await done;
  }
  async function json(route, body) {
    const res = await fetch(
      base + route,
      body
        ? {
            method: "POST",
            headers: {
              "x-soundfield": "1",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }
        : {},
    );
    const result = await res.json();
    assert.equal(res.status, 200, route + ": " + JSON.stringify(result));
    return result;
  }
  async function ready(id) {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const song = await json("/api/track?id=" + id);
      if (song.status === "ready") return song;
      assert.notEqual(song.status, "failed", song.error);
      await delay(50);
    }
    assert.fail("track did not become ready: " + id);
  }
  t.after(async () => {
    await stop();
    await rm(dir, { force: true, recursive: true });
  });
  await start();
  const lib = await json("/api/library");
  assert.equal(lib.prefs.volume, 0.3);
  assert.equal(lib.prefs.selected, "studio-0");
  await ready(oldId);
  const { tracks } = await json("/api/search?q=fixture");
  const [pick, extra, transient] = tracks;
  assert.equal((await json("/api/library")).tracks.length, 1);
  assert.equal((await json("/api/track?id=" + pick.id)).title, pick.title);
  const unknown = await fetch(base + "/api/actions", {
    method: "POST",
    headers: { "x-soundfield": "1" },
    body: JSON.stringify({
      action: "favorite",
      id: "netease-500",
      value: true,
    }),
  });
  assert.equal(unknown.status, 404);
  await json("/api/actions", {
    action: "favorite",
    id: transient.id,
    value: false,
  });
  assert.equal((await json("/api/library")).tracks.length, 1);
  const lyrics = await json("/api/lyrics?id=" + pick.id);
  assert.equal(lyrics.status, "synced");
  assert.equal(lyrics.lines[1].time, 18.25);
  await json("/api/actions", { action: "favorite", id: pick.id, value: true });
  assert.equal((await json("/api/track?id=" + pick.id)).status, "online");
  const { id: mine } = await json("/api/playlists", {
    action: "create",
    title: "My list",
    trackId: pick.id,
  });
  await json("/api/actions", { action: "cache", id: pick.id });
  await ready(pick.id);
  const remote = { input: "https://music.163.com/playlist?id=123" };
  const { id: imported } = await json("/api/import", remote);
  let remembered = await json("/api/track?id=" + pick.id);
  assert.equal(remembered.duration, pick.duration);
  assert.equal(remembered.cover, pick.cover);
  assert.equal(remembered.artist, pick.artist);
  assert.equal(remembered.album, pick.album);
  await json("/api/playlists", {
    action: "remove",
    playlistId: imported,
    trackId: pick.id,
  });
  await json("/api/playlists", {
    action: "add",
    playlistId: imported,
    trackId: extra.id,
  });
  await json("/api/import", remote);
  await ready(extra.id);

  const batch = (action, trackIds, fields = {}) =>
    json("/api/batch", { action, trackIds, ...fields });
  const created = await batch(
    "create",
    [pick.id, extra.id, pick.id, "studio-1"],
    { title: "Batch" },
  );
  assert.equal(created.changed, 3);
  assert.equal(
    (await batch("add", [oldId, pick.id, oldId], { playlistId: created.id }))
      .changed,
    1,
  );
  assert.equal(
    (
      await batch("remove", [pick.id, pick.id, extra.id], {
        playlistId: created.id,
      })
    ).changed,
    2,
  );
  assert.equal(
    (await batch("add", [extra.id, "studio-0"], { playlistId: imported }))
      .changed,
    1,
  );
  assert.equal(
    (await batch("remove", [extra.id], { playlistId: imported })).changed,
    1,
  );
  assert.equal((await batch("unfavorite", [pick.id, pick.id])).changed, 1);
  assert.equal((await batch("unfavorite", [pick.id])).changed, 0);
  await json("/api/import", remote);
  // This request exceeds the default JSON body limit but fits the bulk endpoint's limit.
  assert.equal(
    (
      await batch(
        "unfavorite",
        Array.from({ length: 9000 }, (_, i) => "old-" + i),
      )
    ).changed,
    0,
  );
  const overLimit = await fetch(base + "/api/batch", {
    method: "POST",
    headers: { "x-soundfield": "1" },
    body: "x".repeat(2 * 1024 * 1024 + 1),
  });
  assert.equal(overLimit.status, 413);

  await json("/api/actions", { action: "played", id: pick.id });
  await stop();
  await start(true);
  const saved = await json("/api/library");
  assert.deepEqual(saved.playlists.find((p) => p.id === mine).tracks, [
    pick.id,
  ]);
  assert.deepEqual(saved.playlists.find((p) => p.id === imported).tracks, [
    "studio-0",
  ]);
  assert.deepEqual(saved.playlists.find((p) => p.id === created.id).tracks, [
    "studio-1",
    oldId,
  ]);
  assert.deepEqual(saved.favorites, []);
  assert.deepEqual(saved.recent, [pick.id]);
  assert.equal(saved.prefs.selected, pick.id);
  assert.equal(
    (await fetch(base + "/api/track?id=" + transient.id)).status,
    404,
  );
  assert.deepEqual(await json("/api/lyrics?id=" + pick.id), lyrics);
  remembered = await json("/api/track?id=" + pick.id);
  assert.equal(remembered.status, "ready");
  const media = await fetch(base + remembered.audio, {
    headers: { range: "bytes=0-63" },
  });
  assert.equal(media.status, 206);
  assert.deepEqual(
    Buffer.from(await media.arrayBuffer()),
    (
      await readFile(new URL("../public/music/studio-0.m4a", import.meta.url))
    ).subarray(0, 64),
  );
});

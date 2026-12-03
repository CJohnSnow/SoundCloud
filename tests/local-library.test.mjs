import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

test("关联本地文件后保留歌单信息，重启后可以按字节范围读取音频", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-library-test-"));
  const id = "netease-12";
  const track = {
    id,
    title: "歌曲",
    artist: "歌手",
    source: "netease",
    duration: 92,
    status: "failed",
  };
  await writeFile(
    join(dir, "library.json"),
    JSON.stringify({ tracks: { [id]: track } }),
  );
  let server;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null)
      return;
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  async function start() {
    server = spawn(
      process.execPath,
      [fileURLToPath(new URL("../server/index.mjs", import.meta.url))],
      {
        env: { ...process.env, SOUNDFIELD_DATA: dir, PORT: "0" },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const lines = createInterface({ input: server.stdout });
    try {
      const [url] = await once(lines, "line", {
        signal: AbortSignal.timeout(5000),
      });
      return url;
    } finally {
      lines.close();
    }
  }
  const url = await start();
  const bytes = await readFile(
    new URL("../public/music/studio-0.m4a", import.meta.url),
  );
  const endpoint = url + "/api/local?name=sample.m4a&duration=97&track=" + id;
  const options = {
    method: "POST",
    headers: { "x-soundfield": "1" },
    body: bytes,
  };
  assert.equal((await fetch(endpoint, options)).status, 201);
  assert.equal((await fetch(endpoint, options)).status, 409);
  assert.equal((await readdir(join(dir, "Audio"))).length, 1);
  await stop();
  const restarted = await start();
  const { tracks } = await fetch(restarted + "/api/library").then((r) =>
    r.json(),
  );
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, track.title);
  assert.equal(tracks[0].artist, track.artist);
  assert.equal(tracks[0].status, "ready");
  assert.equal(tracks[0].linked, true);
  const audio = await fetch(restarted + tracks[0].audio, {
    headers: { Range: "bytes=128-511" },
  });
  assert.equal(audio.status, 206);
  assert.deepEqual(
    Buffer.from(await audio.arrayBuffer()),
    bytes.subarray(128, 512),
  );
});

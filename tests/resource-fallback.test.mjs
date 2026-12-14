import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveAudio } from "../server/audio-file.mjs";
import { cacheFromSources } from "../server/resources.mjs";

const song = { id: "qq-7", title: "示例", artist: "艺人" };
const fails = (name, error) => ({
  name,
  cache: async () => {
    throw error;
  },
});

test("检测到实际录音时长不符时丢弃临时下载", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "soundfield-time-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const recording = await readFile(new URL("../public/music/studio-0.m4a", import.meta.url));
  const url = "https://example.com/sample";
  await assert.rejects(
    saveAudio(url, url, { ...song, duration: 240 }, dir, {
      allowedMedia: () => true,
      fetchImpl: async () => new Response(recording),
    }),
    /音源时长与歌单不符/,
  );
  assert.deepEqual(await readdir(dir), []);
});

test("前一个音源返回片段后，继续缓存下一来源的完整音频并记录来源", async () => {
  const seen = [];
  const providers = [
    fails("来源一", new Error("音频时长不符")),
    {
      name: "来源二",
      cache: async () => ({
        path: "/local/audio",
        sourceUrl: "https://example.com/song",
      }),
    },
    { name: "来源三", cache: () => assert.fail("已有完整文件") },
  ];
  const result = await cacheFromSources(song, "/local", providers, {
    onSource: (name) => seen.push(name),
  });
  assert.equal(result.provider, "来源二");
  assert.equal(result.path, "/local/audio");
  assert.deepEqual(seen, ["来源一", "来源二"]);
});

test("所有来源失败时，保留每个来源的原因", async () => {
  const providers = [
    fails("来源一", new Error("没有该录音")),
    fails("来源二", new Error("仅提供片段")),
  ];
  await assert.rejects(cacheFromSources(song, "/local", providers), (error) => {
    assert.deepEqual(error.attempts, [
      { provider: "来源一", reason: "没有该录音" },
      { provider: "来源二", reason: "仅提供片段" },
    ]);
    return true;
  });
});

test("本地空间不足或调用方取消时停止访问其余来源", async () => {
  const disk = Object.assign(new Error("disk full"), { code: "ENOSPC" });
  const unused = { name: "下一来源", cache: () => assert.fail("应提前结束") };
  await assert.rejects(
    cacheFromSources(song, "/local", [fails("来源一", disk), unused]),
    /磁盘空间/,
  );
  const controller = new AbortController();
  const first = {
    name: "来源一",
    cache: () => {
      controller.abort();
      throw controller.signal.reason;
    },
  };
  await assert.rejects(
    cacheFromSources(song, "/local", [first, unused], {
      signal: controller.signal,
    }),
    { name: "AbortError" },
  );
});

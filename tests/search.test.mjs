import test from "node:test";
import assert from "node:assert/strict";
import { createCatalogSearch } from "../server/search.mjs";

const nSong = {
  id: 11, name: "测试 &amp; 检查", ar: [{ name: "甲" }, { name: "乙" }],
  al: { name: "专辑", picUrl: "http://p1.music.126.net/test.jpg" }, dt: 180400,
};
const qSong = {
  songid: 22, songname: "测试 &amp; 检查", songmid: "xyz12", singer: [{ name: "甲" }, { name: "乙" }],
  albumname: "专辑", albummid: "ABC", interval: 180,
};
const nResponse = songs => Response.json({ code: 200, result: { songs } });
const qResponse = list => Response.json({ code: 0, data: { song: { list } } });

test("search preserves provider identities, versions, covers and artist lists; get trusts only returned IDs", async () => {
  let calls = 0;
  const catalog = createCatalogSearch({ fetchImpl: async url => {
    calls++;
    if (url.hostname === "music.163.com") {
      assert.equal(url.searchParams.get("s"), "测试");
      return nResponse([nSong, nSong, { ...nSong, id: 12, name: "测试 (Live)" }, { ...nSong, id: "bad" }]);
    }
    assert.equal(url.searchParams.get("w"), "测试");
    return qResponse([qSong, { ...qSong, songid: 23, singer: [] }]);
  } });
  const first = await catalog.search("  测试  ");
  assert.deepEqual(first.tracks.map(track => track.id), ["netease-11", "qq-22", "netease-12"]);
  assert.deepEqual(first.tracks[0], { id: "netease-11", source: "netease", title: "测试 & 检查", artist: "甲 / 乙",
    album: "专辑", duration: 180, cover: "https://p1.music.126.net/test.jpg" });
  assert.equal(first.tracks[1].mid, "xyz12");
  assert.match(first.tracks[1].cover, /M000ABC\.jpg$/);
  first.tracks[0].title = "changed";
  catalog.get("qq-22").mid = "changed";
  assert.equal(catalog.get("qq-22").mid, "xyz12");
  assert.equal((await catalog.search("测试")).tracks[0].title, "测试 & 检查");
  assert.equal(calls, 2);
  assert.equal(catalog.get("netease-999"), undefined);
});

test("a partial result remains actionable during provider recovery and expires after 15 minutes", async () => {
  let time = 1000, restored = false;
  const catalog = createCatalogSearch({ now: () => time, fetchImpl: async url => {
    if (url.hostname === "music.163.com") return restored ? nResponse([]) : nResponse([nSong]);
    if (!restored) throw new Error("offline");
    return qResponse([qSong]);
  } });
  const partial = await catalog.search("测试");
  assert.match(partial.warning, /QQ/);
  restored = true;
  time += 16000;
  const result = await catalog.search("测试");
  assert.equal(result.warning, undefined);
  assert.equal(catalog.get("netease-11").artist, "甲 / 乙");
  assert.equal(catalog.get("qq-22").mid, "xyz12");
  time += 15 * 60 * 1000;
  assert.equal(catalog.get("netease-11"), undefined);
  assert.equal(catalog.get("qq-22"), undefined);
});

test("malformed upstream responses report failure, and no matches remain an ordinary result", async () => {
  const offline = createCatalogSearch({ fetchImpl: async () => Response.json({}) });
  await assert.rejects(offline.search("测试"), { status: 503 });
  await assert.rejects(offline.search("a".repeat(161)), { status: 400 });
  assert.deepEqual(await offline.search(" "), { tracks: [] });
  await assert.rejects(offline.search("测试", { signal: AbortSignal.abort() }), { name: "AbortError" });
  const empty = createCatalogSearch({ fetchImpl: async url => url.hostname === "music.163.com"
    ? Response.json({ code: 200, result: { songCount: 0 } }) : qResponse([]) });
  assert.deepEqual(await empty.search("nobody"), { tracks: [] });
});

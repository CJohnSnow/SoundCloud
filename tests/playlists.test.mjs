import assert from 'node:assert/strict';
import test from 'node:test';
import { importPlaylist } from '../server/playlists.mjs';

const json = value => Response.json(value);

test('网易云分享文本可展开短链接，分批补全并按歌单顺序排列曲目', async t => {
  const song = id => ({ id, name: `曲目 ${id}`, ar: [{ name: '甲' }, { name: '乙' }], al: { name: '专辑' }, dt: 185920 });
  let requested;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.hostname === '163cn.tv') {
      assert.equal(opts.redirect, 'manual');
      return Response.redirect('https://y.music.163.com/m/playlist?id=212');
    }
    if (url.pathname.endsWith('/playlist/detail')) {
      assert.equal(url.searchParams.get('id'), '212');
      return json({ code: 200, playlist: { name: '晚风', trackCount: 4, tracks: [song(4)], trackIds: [4, 2, 3, 1].map(id => ({ id })) } });
    }
    requested = JSON.parse(url.searchParams.get('c')).map(s => s.id);
    return json({ code: 200, songs: [song(1), song(2)] });
  });
  const list = await importPlaylist('分享歌单《晚风》 https://163cn.tv/ab24(来自@网易云音乐)');
  assert.equal(list.id, 'netease-212');
  assert.deepEqual(requested, [2, 3, 1]);
  assert.deepEqual(list.tracks.map(t => t.id), ['netease-4', 'netease-2', 'netease-1']);
  assert.equal(list.tracks[0].artist, '甲 / 乙');
  assert.equal(list.tracks[0].duration, 186);
  assert.match(list.warning, /3 \/ 4/);
});

test('QQ 音乐使用目录位置翻页，保留部分不可见歌曲时的导入数量', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { disstid, song_begin } = JSON.parse(url.searchParams.get('data')).detail.param;
    calls.push([disstid, song_begin]);
    const tracks = song_begin === 0 ? Array.from({ length: 98 }, (_, i) => i + 1) : [101, 102];
    return json({ code: 0, detail: { code: 0, data: {
      code: 0, dirinfo: { title: 'A &amp; B', songnum: 102, dir_show: 1 },
      songlist: tracks.map(id => ({ id, name: `歌曲 ${id}`, singer: [{ name: '歌手' }], album: { mid: 'ab' }, interval: 90 })),
    } } });
  });
  const result = await importPlaylist('https://i2.y.qq.com/n3/other/pages/details/playlist.html?id=77');
  assert.deepEqual(calls, [[77, 0], [77, 100]]);
  assert.equal(result.title, 'A & B');
  assert.equal(result.tracks.at(-1).id, 'qq-102');
  assert.match(result.warning, /100 \/ 102/);
});

test('只访问平台分享地址并拒绝外部跳转和非歌单链接', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.hostname);
    return Response.redirect('https://example.com/playlist?id=1');
  });
  await assert.rejects(importPlaylist('https://163cn.tv/ab23'), /短链接/);
  await assert.rejects(importPlaylist('https://example.com/#/playlist?id=2'), /分享链接/);
  await assert.rejects(importPlaylist('https://music.163.com/song?id=22'), /歌单页面/);
  assert.deepEqual(calls, ['163cn.tv']);
});

test('空歌单可导入，未公开的歌单返回提示', async t => {
  t.mock.method(globalThis, 'fetch', async url => json({
    code: 200, playlist: { privacy: url.searchParams.get('id') === '55' ? 10 : 0, name: '歌单', tracks: [], trackCount: 0, trackIds: [] },
  }));
  const empty = await importPlaylist('https://music.163.com/#/playlist?id=54');
  assert.deepEqual(empty.tracks, []);
  assert.equal(empty.warning, undefined);
  await assert.rejects(importPlaylist('https://music.163.com/#/playlist?id=55'), /公开/);
});

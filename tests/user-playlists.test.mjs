import assert from 'node:assert/strict';
import test from 'node:test';
import { editPlaylist, mergeImport } from '../server/user-playlists.mjs';

test('本地歌单可留空或带曲目创建，重复的增删请求保持一致', () => {
  const db = { playlists: {} };
  const empty = editPlaylist(db, { action: 'create', title: '  周末  ' });
  assert.match(empty.id, /^user-/);
  assert.equal(empty.title, '周末');
  assert.deepEqual(empty.tracks, []);
  const list = editPlaylist(db, { action: 'create', title: '收藏夹', trackId: 'studio-0' });
  for (const action of ['add', 'add']) editPlaylist(db, { action, playlistId: list.id, trackId: 'qq-12' });
  assert.deepEqual(list.tracks, ['studio-0', 'qq-12']);
  for (const action of ['remove', 'remove']) editPlaylist(db, { action, playlistId: list.id, trackId: 'qq-12' });
  assert.deepEqual(db.playlists[list.id].tracks, ['studio-0']);
  assert.equal(list.platform, 'local');
  assert.throws(() => editPlaylist(db, { action: 'add', playlistId: '__proto__', trackId: 'xx' }), { status: 404 });
  assert.throws(() => editPlaylist(db, { action: 'create', title: '  ' }), /歌单名称/);
});

test('旧版导入歌单上的本地增删跨重新导入保留，重复条目只出现一次', () => {
  const info = { id: 'qq-1234', title: '周末', platform: 'qq' };
  const db = { playlists: { [info.id]: { ...info, tracks: ['a', 'b', 'c'] } } };
  const change = (action, trackId) => editPlaylist(db, { action, trackId, playlistId: info.id });
  change('remove', 'b');
  change('add', 'studio-0');
  change('add', 'local-file');
  const imported = mergeImport(db.playlists[info.id], { ...info, title: '新的名称' }, ['d', 'b', 'c', 'd', 'studio-0']);
  assert.deepEqual(imported.tracks, ['d', 'c', 'studio-0', 'local-file']);
  assert.equal(imported.title, '新的名称');
  db.playlists[info.id] = imported;
  change('add', 'b');
  change('remove', 'studio-0');
  assert.deepEqual(mergeImport(imported, info, ['c', 'b', 'studio-0', 'd']).tracks, ['c', 'd', 'local-file', 'b']);
});

test('平台仅返回部分曲目时保留已导入歌曲，后续完整导入采用平台最新顺序', () => {
  const info = { id: 'netease-12', title: '歌单', platform: 'netease' };
  const old = { ...info, tracks: ['a', 'c', 'b', 'studio-1'], localAdds: ['studio-1'], localRemovals: ['x'] };
  const partial = mergeImport(old, { ...info, warning: '1 首无法读取' }, ['x', 'c', 'd']);
  assert.deepEqual(partial.tracks, ['a', 'c', 'b', 'd', 'studio-1']);
  const complete = mergeImport(partial, info, ['d', 'c', 'x', 'b']);
  assert.deepEqual(complete.tracks, ['d', 'c', 'b', 'studio-1']);
  assert.equal(complete.warning, undefined);
});

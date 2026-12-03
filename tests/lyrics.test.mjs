import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createLyricsService, parseLyrics} from '../server/lyrics.mjs';

async function folder(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'soundfield-lyrics-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('LRC offsets, repeated tags, metadata and fractions normalize to seconds', () => {
  const parsed = parseLyrics('[ar:Test]\n[offset:250]\n[00:06.2][00:02.25]Orange paper cranes\n[00:12.005]Last lantern', '', 'Test');
  assert.deepEqual(parsed.lines, [
    {time: 2, text: 'Orange paper cranes'}, {time: 5.95, text: 'Orange paper cranes'}, {time: 11.755, text: 'Last lantern'}
  ]);
  assert.equal(parseLyrics('', 'Two empty pages\nGreen notebook').status, 'plain');
});

test('exact NetEase lyrics persist for offline use after restart', async t => {
  const dir = await folder(t);
  const track = {id: 'netease-12', artist: 'Sample Artist', title: 'Paper Bird'};
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('id'), '12');
    return Response.json({code: 200, lrc: {lyric: '[00:01.9]A folded wing'}});
  });
  const getLyrics = createLyricsService(dir);
  const [first, other] = await Promise.all([getLyrics(track), getLyrics(track)]);
  assert.deepEqual(first, other);
  assert.equal(first.status, 'synced');
  assert.equal(mock.mock.callCount(), 1);
  mock.mock.mockImplementation(async () => { throw Error('offline'); });
  assert.deepEqual(await createLyricsService(dir)(track), first);
  assert.equal(mock.mock.callCount(), 1);
});

test('local filename match rejects alternate length and keeps only the matching recording', async t => {
  const dir = await folder(t);
  const track = {id:'local-123', title:'Birdhouse - Empty Chair', artist:'本地导入', album:'本地音乐', duration:143.2};
  const row = {artistName:'Birdhouse', trackName:'Empty Chair', albumName:'', plainLyrics:'The hinge is quiet'};
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('artist_name'), 'Birdhouse');
    if (url.pathname.endsWith('/get')) return Response.json({...row, duration: 202});
    return Response.json([{...row, duration: 201}, {...row, duration: 143}]);
  });
  const result = await createLyricsService(dir)(track);
  assert.equal(result.status, 'plain');
  assert.equal(result.source, 'LRCLIB');
});

test('offline lookup is retriable and separate from clean missing or instrumental states', async t => {
  const dir = await folder(t);
  const track = {id:'qq-abc',title:'Copper Fog',artist:'Invented Duo',duration:121};
  const getLyrics = createLyricsService(dir);
  const mock = t.mock.method(globalThis,'fetch', async () => {throw Error('offline')});
  assert.equal((await getLyrics(track)).status, 'error');
  mock.mock.mockImplementation(async url => url.pathname.endsWith('/get') ? new Response(null, {status:404}) : Response.json([]));
  assert.equal((await getLyrics(track)).status, 'missing');
  const count = mock.mock.callCount();
  assert.equal((await getLyrics({id:'studio-0'})).status, 'instrumental');
  assert.equal(mock.mock.callCount(), count);
});

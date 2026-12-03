import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveOpenAudio, isOpenAudioMediaURL} from '../server/open-audio.mjs';

const song = {title: 'Nightfall', artist: 'Evening', duration: 204};
const cdn = 'https://val008.open-audio-validator.com/tracks/cidstream/baev1?signature=test';
const upload = {
  title: song.title, user: {name: song.artist}, duration: 205, is_downloadable: true, is_download_gated: false,
  access: {download: true}, is_available: true, permalink: '/evening/nightfall', download: {url: cdn}
};

test('Audius uses the artist-enabled download after excluding wrong recordings', async t => {
  const wrong = [
    {user: {name: 'Other Artist'}}, {title: 'Nightfall (live)'}, {duration: 135},
    {is_downloadable: false}, {is_download_gated: true}, {download_conditions: {follow_user_id: 1}},
    {cover_original_song_title: song.title}, {stem_of: {parent_track_id: 9}}, {access: {download: false}},
    {download: {url: 'https://example.com/tracks/cidstream/baev1?signature=test'}}
  ];
  const rejected = wrong.map(overrides => ({...upload, ...overrides, permalink:'/other/wrong'}));
  t.mock.method(globalThis, 'fetch', async () => Response.json({data: [...rejected, upload]}));
  const result = await resolveOpenAudio(song);
  assert.equal(result.sourceUrl, 'https://audius.co/evening/nightfall');
  assert.equal(result.url.href, cdn);
  assert.equal(result.provider, 'Audius');
});

test('Audius only allows HTTPS audio paths on supported content nodes', () => {
  assert.ok(isOpenAudioMediaURL(cdn));
  for (const value of [cdn.replace('https:', 'http:'), cdn.replace('.com/', '.com.example/'),
    cdn.replace('val008', 'someone@val008'), cdn.replace('/tracks/', '/other/'), 'http://localhost/audio']) {
    assert.equal(isOpenAudioMediaURL(value), false);
  }
});

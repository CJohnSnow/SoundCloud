import {test} from 'node:test';
import assert from 'node:assert/strict';
import {archiveFetch, isArchiveURL} from '../server/archive-fetch.mjs';

test('archive download redirects stay on the archive or its numbered storage nodes', async () => {
  for (const host of ['archive.org', 'ia802805.us.archive.org', 'dn710807.ca.archive.org', 'ia803100.archive.org']) {
    assert.equal(isArchiveURL('https://' + host + '/download/foo'), true);
  }
  for (const value of ['https://archive.org.example/test', 'http://archive.org/test', 'https://name@archive.org/test',
    'https://archive.org:123/test', 'https://archive.org.evil.invalid/test']) {
    await assert.rejects(archiveFetch(value), /地址/);
  }
});

test('archive transport preserves a caller cancellation before contacting the network', async () => {
  const signal = AbortSignal.abort(new Error('取消下载'));
  await assert.rejects(archiveFetch('https://archive.org/metadata/testmp3testfile', {signal}), /取消下载/);
});

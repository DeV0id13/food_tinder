import test from 'node:test';
import assert from 'node:assert/strict';
import {PhotoDownloads, readPhoto} from '../src/utils/photo-loader.js';

test('a photo reports actual received bytes for a known, uncompressed length', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.from([1, 2]));
      controller.enqueue(Uint8Array.from([3, 4, 5, 6, 7, 8]));
      controller.close();
    },
  });
  const response = new Response(body, {
    headers: {'Content-Length': '8', 'Content-Type': 'image/webp'},
  });
  const updates = [];
  const {blob} = await readPhoto(response, (value) => updates.push(value));
  assert.deepEqual(updates, [0, 0.25, 1]);
  assert.equal(blob.type, 'image/webp');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('unknown or encoded lengths never become approximate percentages', async () => {
  for (const headers of [{}, {'Content-Length': '3', 'Content-Encoding': 'gzip'}]) {
    const response = new Response('decoded bytes', {headers: {...headers, 'Cache-Control': 'private, no-store'}});
    const {blob, keep} = await readPhoto(response, () => assert.fail('Unexpected numeric progress'));
    assert.equal(await blob.text(), 'decoded bytes');
    assert.equal(keep, false);
  }
});

test('cards share an in-flight download across rerenders and reuse its cached image', async () => {
  let resolve;
  const body = new Promise((pass) => { resolve = pass; });
  let calls = 0;
  let signal;
  const downloads = new PhotoDownloads(async (_url, _priority, controllerSignal) => {
    calls += 1;
    signal = controllerSignal;
    return body;
  });
  const key = '/media/meal.webp';
  const first = downloads.subscribe(key, 'low', () => {});
  first.release();
  const second = downloads.subscribe(key, 'high', () => {});
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(signal.aborted, false);
  resolve({blob: new Blob(['image']), keep: true});
  const objectUrl = await second.ready;
  second.release();
  await Promise.resolve();
  const cached = downloads.subscribe(key, 'low', () => {});
  assert.equal(await cached.ready, objectUrl);
  assert.equal(calls, 1);
  cached.release();
  downloads.remove(key, downloads.entries.get(key));
});

test('a detached photo aborts its request and no-store object URLs are revoked after use', async () => {
  const pending = new PhotoDownloads((_url, _priority, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const first = pending.subscribe('/media/loading.webp', 'high', () => {});
  first.release();
  await assert.rejects(first.ready, {name: 'AbortError'});
  assert.equal(pending.entries.size, 0);

  const noStore = new PhotoDownloads(async () => ({blob: new Blob(['image']), keep: false}));
  const second = noStore.subscribe('/media/temporary.webp', 'high', () => {});
  const objectUrl = await second.ready;
  second.release();
  await Promise.resolve();
  assert.equal(noStore.entries.size, 0);
  await assert.rejects(fetch(objectUrl));
});

test('the idle photo cache revokes old URLs without evicting photos still in use', async () => {
  const downloads = new PhotoDownloads(async () => ({blob: new Blob(['image']), keep: true}));
  const subscribe = (key) => downloads.subscribe(key, 'low', () => {});
  const visible = subscribe('/visible');
  const visibleUrl = await visible.ready;
  const idle = subscribe('/idle');
  const idleUrl = await idle.ready;
  idle.release();
  for (let count = 0; count < 48; count += 1) {
    const photo = subscribe(`/photo/${count}`);
    await photo.ready;
    photo.release();
  }
  await Promise.resolve();
  assert.equal(downloads.entries.size, 49);
  await assert.rejects(fetch(idleUrl));
  assert.equal(await (await fetch(visibleUrl)).text(), 'image');
  visible.release();
  for (const [url, entry] of downloads.entries) downloads.remove(url, entry);
});

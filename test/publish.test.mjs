// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CapacityError, encode, Store } from '../src/store.mjs';
import { pendingPublication, publicationMode, publish } from '../src/publish.mjs';
import { directory, record, settings } from './helpers.mjs';

const NOW = '2026-12-08T00:00:00.000Z';

test('Pages contains only JSON with immutable snapshot paths and consistent account details', async (t) => {
  const root = await directory(t);
  const config = settings();
  const data = join(root, 'data');
  const output = join(root, '_site');
  const store = await Store.open(data, config);
  await store.upsert(record(123456));
  await store.checkpoint(NOW);
  const result = await publish(data, output, config);
  assert.equal(result.mode, 'pages');
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  assert.ok(manifest.buckets[0].path.startsWith(`snapshots/${manifest.generation}/`));
  const bucket = JSON.parse(await readFile(join(output, manifest.buckets[0].path), 'utf8'));
  const detail = JSON.parse(await readFile(join(output, `snapshots/${manifest.generation}/users/12/34/123456.json`), 'utf8'));
  assert.deepEqual(detail.github, bucket.users[0].github);
  const paths = await readdir(output, { recursive: true });
  for (const path of paths) if ((await stat(join(output, path))).isFile()) assert.ok(path.endsWith('.json'), path);
  assert.equal(paths.some((path) => path.endsWith('state.json')), false);
});

test('Release storage uploads changed shards and preserves prior immutable references', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.publish.mode = 'release';
  const data = join(root, 'data');
  const output = join(root, '_site');
  let store = await Store.open(data, config);
  await store.upsert(record(1));
  await store.upsert(record(300));
  await store.checkpoint(NOW);
  const assets = new Map();
  const uploads = [];
  const uploadAssets = async (files, snapshot) => {
    uploads.push(files.map((file) => file.logical));
    const urls = new Map();
    for (const file of files) {
      const url = `https://github.com/${config.repository}/releases/download/data-${snapshot.generation}/${file.kind}-${file.key}.json`;
      assets.set(url, await readFile(file.absolute, 'utf8'));
      urls.set(file.path, url);
    }
    return urls;
  };
  await publish(data, output, config, { uploadAssets, now: NOW });
  store = await Store.open(data, config);
  const untouched = store.manifest.buckets.find((bucket) => bucket.id === 1).path;
  assert.ok(untouched.startsWith('https://github.com/LIghtJUNction/devrel/releases/download/'));
  assert.equal(store.state.local_data_bytes, 0);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.ok(assets.has(String(url)), `Unexpected remote shard ${url}`);
    return new Response(assets.get(String(url)), { status: 200 });
  };
  t.after(() => { globalThis.fetch = previousFetch; });
  const user = await store.get(1);
  await store.upsert({ ...user, github: { ...user.github, followers: 22 } });
  await store.checkpoint('2026-12-08T01:00:00.000Z');
  const second = await publish(data, output, config, { uploadAssets, now: '2026-12-08T01:00:00.000Z' });
  assert.equal(second.assets_uploaded, 1);
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.buckets.find((bucket) => bucket.id === 1).path, untouched);
  assert.ok(uploads[0].length > uploads[1].length);
  assert.deepEqual(await readdir(output), ['manifest.json']);
});

test('publication and source capacity failures cannot silently advance a durable cursor', async (t) => {
  const root = await directory(t);
  const config = settings();
  let store = await Store.open(root, config);
  await store.upsert(record(1));
  await store.checkpoint(NOW);
  const saved = await readFile(join(root, 'manifest.json'), 'utf8');
  config.storage.max_file_bytes = 200;
  store = await Store.open(root, config);
  store.manifest.sync.discovery_since = 999;
  await store.upsert(record(2));
  await assert.rejects(store.checkpoint('2026-12-08T01:00:00.000Z'), CapacityError);
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), saved);
  const manifest = JSON.parse(saved);
  const state = JSON.parse(await readFile(join(root, 'state.json'), 'utf8'));
  config.publish.mode = 'pages';
  config.publish.pages_budget_bytes = 100;
  assert.throws(() => publicationMode(manifest, state, config), CapacityError);
  config.publish.mode = 'auto';
  assert.equal(publicationMode(manifest, state, config).mode, 'release');
});

test('an interrupted Release upload keeps the same generation and resumes before more collection', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.publish.mode = 'release';
  const data = join(root, 'data');
  const output = join(root, '_site');
  const store = await Store.open(data, config);
  await store.upsert(record(1));
  await store.checkpoint(NOW);
  const generation = store.manifest.generation;
  await assert.rejects(publish(data, output, config, { uploadAssets: async () => { throw new Error('upload interrupted'); } }), /upload interrupted/u);
  assert.equal((await pendingPublication(data)).generation, generation);
  assert.equal(JSON.parse(await readFile(join(data, 'manifest.json'), 'utf8')).generation, generation);
  await publish(data, output, config, { now: NOW, uploadAssets: async (files, snapshot) => {
    assert.equal(snapshot.generation, generation);
    return new Map(files.map((file) => [file.path, `https://github.com/${config.repository}/releases/download/data-${snapshot.generation}/${file.kind}-${file.key}.json`]));
  } });
  assert.equal(await pendingPublication(data), null);
});

test('an interrupted checkpoint rolls forward its journal before another sync opens data', async (t) => {
  const root = await directory(t);
  const config = settings();
  let store = await Store.open(root, config);
  await store.checkpoint(NOW);
  const state = { ...store.state, hydration_after_id: 42 };
  const manifest = { ...store.manifest, generation: 'resumed-checkpoint' };
  const staging = '.devrel-tmp-00000000-0000-0000-0000-000000000001';
  await mkdir(join(root, staging));
  const writes = [];
  for (const [path, value] of [['manifest.json', manifest], ['state.json', state]]) {
    const content = encode(value);
    const file = String(writes.length);
    await writeFile(join(root, staging, file), content);
    writes.push({ path, file, sha256: createHash('sha256').update(content).digest('hex') });
  }
  await writeFile(join(root, '.transaction.json'), encode({ staging, writes, deletes: [] }));
  await rename(join(root, staging, '0'), join(root, 'manifest.json'));
  store = await Store.open(root, config);
  assert.equal(store.manifest.generation, 'resumed-checkpoint');
  assert.equal(store.state.hydration_after_id, 42);
  await assert.rejects(stat(join(root, '.transaction.json')), { code: 'ENOENT' });
});

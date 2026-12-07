// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store, readDataJSON } from '../src/store.mjs';
import { candidateBuckets, matchesText } from '../src/query.mjs';
import { normalize, queryGrams, sparseUserPath, termHash } from '../src/text.mjs';
import { directory, record, settings } from './helpers.mjs';

test('Unicode gram protocol supports English substrings and Chinese without a score', () => {
  assert.equal(normalize('İΣΟΣ RUST 上海'), 'iσοσ rust 上海');
  assert.deepEqual(queryGrams('RUST 上海'), ['rus', 'ust', '上海']);
  assert.deepEqual(queryGrams('RUST\u0085上海'), ['rus', 'ust', '上海']);
  assert.equal(termHash('rust'), '521fe5c9ece1aa1f8b66228171598263574aefc6fa4ba06a61747ec81ee9f5a3');
  assert.equal(sparseUserPath(123456), 'users/12/34/123456.json');
});

test('candidate buckets are intersected and account fields receive the final text check', async (t) => {
  const root = await directory(t);
  const config = settings();
  const store = await Store.open(root, config);
  await store.upsert(record(1, { bio: 'Rust compiler', company: 'Alpha', location: 'Paris' }));
  await store.upsert(record(2, { bio: 'Python tools', company: 'Beta', location: '上海' }));
  await store.upsert(record(300, { bio: 'Rust tools', location: '上海' }));
  await store.checkpoint('2026-12-08T00:00:00.000Z');
  const ids = await candidateBuckets(store.manifest, 'rust 上海', (path) => readDataJSON(root, path, config));
  assert.deepEqual(ids, [0, 1]);
  const matches = [];
  for (const id of ids) {
    for (const user of (await store.loadBucket(id)).users) if (matchesText(user, 'rust 上海')) matches.push(user.github.id);
  }
  assert.deepEqual(matches, [300]);
  assert.deepEqual(await candidateBuckets(store.manifest, 'nonexistentkeyword', (path) => readDataJSON(root, path, config)), []);
});

test('renames remove the old terms while leaving unrelated buckets byte-identical', async (t) => {
  const root = await directory(t);
  const config = settings();
  let store = await Store.open(root, config);
  await store.upsert(record(1, { login: 'oldhandle', name: null, bio: null, company: null, location: null }));
  await store.upsert(record(300, { login: 'unrelated', name: null, bio: null, company: null, location: null }));
  await store.checkpoint('2026-12-08T00:00:00.000Z');
  const untouchedPath = store.manifest.buckets.find((bucket) => bucket.id === 1).path;
  const untouched = await readFile(join(root, untouchedPath), 'utf8');
  store = await Store.open(root, config);
  await store.upsert(record(1, { login: 'newhandle', name: null, bio: null, company: null, location: null }));
  const report = await store.checkpoint('2026-12-08T01:00:00.000Z');
  assert.deepEqual(report.buckets_read, [0]);
  assert.equal(await readFile(join(root, untouchedPath), 'utf8'), untouched);
  assert.deepEqual(await candidateBuckets(store.manifest, 'oldhandle', (path) => readDataJSON(root, path, config)), []);
  assert.deepEqual(await candidateBuckets(store.manifest, 'newhandle', (path) => readDataJSON(root, path, config)), [0]);
  assert.equal(store.manifest.counts.indexed, 2);
});

test('large term shards split without changing lookup semantics or scanning other buckets', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.storage.term_shard_bytes = 64;
  let store = await Store.open(root, config);
  const vocabulary = Array.from({ length: 200 }, (_, id) => `x${id.toString(36).padStart(2, '0')}`).join(' ');
  await store.upsert(record(1, { bio: `alpha beta gamma delta epsilon zeta Rust 上海 ${vocabulary}` }));
  await store.checkpoint('2026-12-08T00:00:00.000Z');
  assert.ok(Object.keys(store.manifest.terms).some((key) => key.length > 2));
  assert.deepEqual(await candidateBuckets(store.manifest, 'epsilon', (path) => readDataJSON(root, path, config)), [0]);
  store = await Store.open(root, config);
  await store.upsert(record(1, { bio: 'theta kappa Rust 上海' }));
  await store.checkpoint('2026-12-08T01:00:00.000Z');
  assert.deepEqual(await candidateBuckets(store.manifest, 'epsilon', (path) => readDataJSON(root, path, config)), []);
  assert.deepEqual(await candidateBuckets(store.manifest, 'theta', (path) => readDataJSON(root, path, config)), [0]);
});

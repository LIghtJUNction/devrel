// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { publicProfile, synchronize } from '../src/sync.mjs';
import { StopSync } from '../src/github.mjs';
import { directory, FakeAPI, ok, profile, record, settings } from './helpers.mjs';

const NOW = '2026-12-08T00:00:00.000Z';

test('a failed next page preserves completed records and resumes its exact cursor', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.discovery_pages = 2;
  let store = await Store.open(root, config);
  const first = new FakeAPI((path) => {
    if (path.includes('since=0&')) return ok([{ id: 1, login: 'one', type: 'User' }, { id: 2, login: 'two', type: 'User' }], { link: '<https://api.github.com/users?since=2&per_page=100>; rel="next"' });
    throw new StopSync('github_503', '2026-12-08T01:00:00.000Z');
  });
  const partial = await synchronize(store, first, { now: NOW });
  assert.equal(partial.stopped, 'github_503');
  assert.equal(partial.sync.discovery_since, 2);
  assert.equal(partial.counts.indexed, 2);
  assert.equal(partial.counts.pending, 2);
  store = await Store.open(root, config);
  const second = new FakeAPI((path) => path.includes('since=2&') ? ok([{ id: 3, login: 'three', type: 'User' }]) : ok([]));
  const completed = await synchronize(store, second, { now: '2026-12-08T01:00:00.000Z' });
  assert.equal(second.calls[0].path, '/users?since=2&per_page=100');
  assert.equal(completed.counts.indexed, 3);
  assert.equal(completed.sync.discovery_since, 3);
  assert.equal(completed.sync.caught_up_at, '2026-12-08T01:00:00.000Z');
});

test('bootstrap high IDs never advance discovery and duplicate records do not increase the count', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.bootstrap_logins = ['LIghtJUNction'];
  config.sync.discovery_pages = 1;
  config.sync.reconcile_pages = 1;
  const store = await Store.open(root, config);
  const api = new FakeAPI((path) => path === '/users/LIghtJUNction'
    ? ok(profile(900000, { login: 'LIghtJUNction' }))
    : ok([{ id: 1, login: 'one', type: 'User' }, { id: 1, login: 'one', type: 'User' }]));
  const result = await synchronize(store, api, { now: NOW });
  assert.equal(result.sync.discovery_since, 1);
  assert.equal(result.sync.reconcile_since, 1);
  assert.equal(result.counts.indexed, 2);
  assert.equal(result.counts.ready, 1);
  assert.equal((await store.get(1)).github.followers, null);
});

test('profile hydration resumes the failing ID and omits private fields', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.hydrate_limit = 5;
  let store = await Store.open(root, config);
  await store.upsert(record(1, { followers: null }, 'pending'));
  await store.upsert(record(2, { followers: null }, 'pending'));
  await store.checkpoint('2026-12-07T00:00:00.000Z');
  const api = new FakeAPI((path) => {
    if (path === '/user/1') return ok(profile(1, { private_repos: 42, two_factor_authentication: true, email: 'private@example.test' }));
    throw new StopSync('github_429', '2026-12-08T01:00:00.000Z');
  });
  await synchronize(store, api, { now: NOW });
  assert.equal(store.state.hydration_after_id, 1);
  assert.equal((await store.get(2)).meta.status, 'pending');
  assert.equal('private_repos' in (await store.get(1)).github, false);
  assert.equal('email' in (await store.get(1)).github, false);
  store = await Store.open(root, config);
  const retry = new FakeAPI((path) => {
    assert.equal(path, '/user/2');
    return ok(profile(2));
  });
  await synchronize(store, retry, { now: '2026-12-08T01:00:00.000Z' });
  assert.equal(store.manifest.counts.ready, 2);
});

test('stable-ID refresh handles renamed accounts, 304 and unavailable profiles', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.refresh_limit = 3;
  const store = await Store.open(root, config);
  for (const id of [1, 2, 3]) await store.upsert(record(id));
  await store.checkpoint('2026-01-01T00:00:00.000Z');
  const api = new FakeAPI((path, options) => {
    if (path === '/user/1') return ok(profile(1, { login: 'renamed' }));
    if (path === '/user/2') {
      assert.equal(options.etag, 'W/"user-2"');
      return { status: 304, data: null, etag: null };
    }
    return { status: 404, data: null, etag: null };
  });
  await synchronize(store, api, { now: NOW });
  assert.equal((await store.get(1)).github.login, 'renamed');
  assert.equal((await store.get(2)).meta.checked_at, NOW);
  assert.equal((await store.get(2)).meta.fetched_at, '2026-01-01T00:00:00.000Z');
  assert.equal((await store.get(3)).meta.status, 'unavailable');
  assert.equal(store.manifest.counts.unavailable, 1);
  assert.equal(store.manifest.counts.ready, 2);
  assert.equal(store.manifest.sync.refresh_after_id, 3);
});

test('an identity mismatch fails and never overwrites the account or advances its refresh cursor', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.refresh_limit = 1;
  let store = await Store.open(root, config);
  await store.upsert(record(1));
  await store.checkpoint('2026-01-01T00:00:00.000Z');
  await assert.rejects(synchronize(store, new FakeAPI(() => ok(profile(2))), { now: NOW }), /numeric ID mismatch/u);
  store = await Store.open(root, config);
  assert.equal((await store.get(1)).github.login, 'person-1');
  assert.equal(store.manifest.sync.refresh_after_id, 0);
});

test('null metadata is retained and bot accounts can be indexed', () => {
  const value = publicProfile({ id: 1, login: 'dependabot[bot]', type: 'Bot', followers: null });
  assert.equal(value.followers, null);
  assert.equal(value.public_repos, null);
  assert.equal(value.name, null);
});

test('a real legacy underscore login survives listing, detail hydration and the saved checkpoint unchanged', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.discovery_pages = 1;
  config.sync.hydrate_limit = 1;
  const legacy = { id: 121, login: 'up_the_irons', type: 'User' };
  let store = await Store.open(root, config);
  const api = new FakeAPI((path) => {
    if (path === '/users?since=0&per_page=100') return ok([legacy]);
    assert.equal(path, '/user/121');
    return ok(legacy);
  });
  const result = await synchronize(store, api, { now: NOW });
  assert.equal(result.sync.discovery_since, 121);
  assert.equal(result.counts.ready, 1);
  assert.equal(api.requests, 2);
  store = await Store.open(root, config);
  assert.equal((await store.get(121)).github.login, legacy.login);
  assert.equal((await store.get(121)).github.followers, null);
  assert.equal((await store.get(121)).meta.status, 'ready');
});

test('allowing historical underscores retains the login character and length restrictions', () => {
  for (const login of ['', 'a/b', 'a\\b', 'a b', 'a\nb', 'a?b', 'a#b', 'a[other]', 'a[bot]/x', 'a'.repeat(101)]) {
    assert.throws(() => publicProfile({ id: 121, login, type: 'User' }), /Invalid GitHub login/u);
  }
});

test('a persisted Retry-After defers manual and push-triggered runs without making an API request', async (t) => {
  const root = await directory(t);
  const config = settings();
  config.sync.discovery_pages = 1;
  let store = await Store.open(root, config);
  await synchronize(store, new FakeAPI(() => { throw new StopSync('github_429', '2026-12-08T02:00:00.000Z'); }), { now: NOW });
  store = await Store.open(root, config);
  const generation = store.manifest.generation;
  const api = new FakeAPI(() => { throw new Error('No request should occur before Retry-After'); });
  const result = await synchronize(store, api, { now: '2026-12-08T01:00:00.000Z' });
  assert.equal(result.deferred, 'retry_after');
  assert.equal(api.requests, 0);
  assert.equal(store.manifest.generation, generation);
  assert.equal(store.manifest.sync.retry_after, '2026-12-08T02:00:00.000Z');
});

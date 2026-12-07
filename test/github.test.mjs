// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, nextSince, StopSync } from '../src/github.mjs';
import { collectionConfig } from '../src/config.mjs';
import { settings } from './helpers.mjs';

test('request budgets and ETag validation avoid extra API requests', async () => {
  const config = settings();
  config.sync.max_requests = 1;
  const requests = [];
  const api = new GitHubClient(config, { token: 'test-secret', fetchImpl: async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(null, { status: 304, headers: { etag: '"same"' } });
  } });
  assert.equal((await api.get('/user/1', { etag: '"same"' })).status, 304);
  assert.equal(requests[0].options.headers['If-None-Match'], '"same"');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-secret');
  await assert.rejects(api.get('/user/2'), (error) => error instanceof StopSync && error.reason === 'request_budget');
  assert.equal(requests.length, 1);
});

test('rate limiting carries a retry time and keeps auth and HTTP errors visible', async () => {
  const config = settings();
  const now = Date.parse('2026-12-08T00:00:00.000Z');
  for (const status of [403, 429]) {
    const api = new GitHubClient(config, { now: () => now, fetchImpl: async () => new Response('{}', { status, headers: { 'retry-after': '120' } }) });
    await assert.rejects(api.get('/user/1'), (error) => error.reason === `github_${status}` && error.retryAfter === '2026-12-08T00:02:00.000Z');
  }
  const badToken = new GitHubClient(config, { fetchImpl: async () => new Response('{}', { status: 401 }) });
  await assert.rejects(badToken.get('/user/1'), /credential \(401\)/u);
  const unavailable = new GitHubClient(config, { fetchImpl: async () => new Response('{}', { status: 503 }) });
  await assert.rejects(unavailable.get('/user/1'), (error) => error.reason === 'github_503');
});

test('API requests and pagination never send the credential to another origin', async () => {
  let calls = 0;
  const api = new GitHubClient(settings(), { token: 'test-secret', fetchImpl: async () => { calls += 1; return new Response('{}'); } });
  await assert.rejects(api.get('https://other.example/users'), /Unsupported/u);
  assert.equal(calls, 0);
  assert.throws(() => nextSince('<https://other.example/users?since=3>; rel="next"', 2, 'https://api.github.com'), /Unexpected/u);
  assert.throws(() => nextSince('<https://api.github.com/users?since=1>; rel="next"', 2, 'https://api.github.com'), /Non-advancing/u);
  assert.equal(nextSince('<https://api.github.com/users?since=3&per_page=100>; rel="next"', 2, 'https://api.github.com'), 3);
});

test('Release-backed collection uses the explicitly reserved publication budget', () => {
  const config = settings();
  config.sync.max_requests = 900;
  config.sync.release_budget = { max_requests: 650, reserve_requests: 350, discovery_pages: 5, hydrate_limit: 550, refresh_limit: 80 };
  const local = { buckets: [{ path: 'buckets/0.json' }], terms: {} };
  assert.equal(collectionConfig(config, local).sync.max_requests, 900);
  const remote = { buckets: [{ path: 'https://github.com/LIghtJUNction/devrel/releases/download/data-1/bucket.json' }], terms: {} };
  const active = collectionConfig(config, remote);
  assert.equal(active.sync.max_requests, 650);
  assert.equal(active.sync.reserve_requests, 350);
  assert.equal(active.sync.refresh_hours, config.sync.refresh_hours);
});

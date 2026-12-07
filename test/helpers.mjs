// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publicProfile } from '../src/sync.mjs';

const defaults = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));

export function settings() {
  const config = structuredClone(defaults);
  config.bucket_size = 256;
  config.bootstrap_logins = [];
  config.sync.discovery_pages = 0;
  config.sync.reconcile_pages = 0;
  config.sync.hydrate_limit = 0;
  config.sync.refresh_limit = 0;
  return config;
}

export async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'devrel-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export function profile(id, changes = {}) {
  return {
    id,
    login: `person-${id}`,
    type: 'User',
    avatar_url: `https://avatars.githubusercontent.com/u/${id}`,
    html_url: `https://github.com/person-${id}`,
    name: `Person ${id}`,
    bio: 'Rust developer in 上海',
    location: 'Shanghai',
    company: 'Example',
    blog: '',
    public_repos: 5,
    public_gists: 2,
    followers: 10,
    following: 3,
    created_at: '2020-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...changes,
  };
}

export function record(id, changes = {}, status = 'ready') {
  return {
    github: publicProfile(profile(id, changes)),
    meta: {
      status,
      source_url: `https://api.github.com/user/${id}`,
      checked_at: status === 'pending' ? null : '2026-01-01T00:00:00.000Z',
      fetched_at: status === 'pending' ? null : '2026-01-01T00:00:00.000Z',
      etag: status === 'ready' ? `W/"user-${id}"` : null,
    },
  };
}

export class FakeAPI {
  constructor(handler) {
    this.handler = handler;
    this.requests = 0;
    this.calls = [];
  }

  async get(path, options = {}) {
    this.requests += 1;
    this.calls.push({ path, options });
    return this.handler(path, options);
  }
}

export function ok(data, extra = {}) {
  return { status: 200, data, etag: '"fresh"', link: null, ...extra };
}

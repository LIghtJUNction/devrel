// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
// Generate a synthetic JSON publication for cross-language integration tests.
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readConfig } from '../src/config.mjs';
import { Store } from '../src/store.mjs';
import { publish } from '../src/publish.mjs';
import { record } from '../test/helpers.mjs';

if (!process.argv[2]) throw new Error('Provide an empty output directory for the synthetic fixture');
const output = resolve(process.argv[2]);
if (output === resolve('data')) throw new Error('Fixture output cannot replace the data directory');
try {
  await stat(join(output, 'manifest.json'));
  throw new Error('Fixture output already contains a manifest');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const data = await mkdtemp(join(tmpdir(), 'devrel-protocol-fixture-'));
try {
  const config = await readConfig(new URL('../config.json', import.meta.url));
  config.publish.mode = 'pages';
  const store = await Store.open(data, config);
  for (const user of [
    record(1, { login: 'alice-rust', name: 'İΣΟΣ', bio: 'Rust systems 上海', company: 'Example Inc', location: 'Shanghai', followers: 0, public_repos: 3 }),
    record(2, { login: 'bob-python', bio: 'Python tools', location: '北京', followers: 15 }),
    record(5000, { login: 'carol-rust', bio: 'Rust developer', location: '上海', followers: 100, public_repos: 10 }),
    record(6000, { login: 'unavailable-person', followers: 200 }, 'unavailable'),
    record(9000, { login: 'pending-user', name: null, bio: null, company: null, location: null, followers: null, following: null, public_repos: null, public_gists: null, created_at: null, updated_at: null }, 'pending'),
    record(10000, { login: 'dependabot[bot]', type: 'Bot', bio: 'Automation', location: null, followers: 0, public_repos: 0 }),
  ]) await store.upsert(user);
  await store.checkpoint('2026-01-01T00:00:00.000Z');
  await publish(data, output, config);
  console.log(JSON.stringify({ fixture: output, accounts: 6, bucket_size: config.bucket_size }));
} finally {
  await rm(data, { recursive: true, force: true });
}

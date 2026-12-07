// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { resolve } from 'node:path';
import { collectionConfig, readConfig } from '../src/config.mjs';
import { GitHubClient } from '../src/github.mjs';
import { Store } from '../src/store.mjs';
import { synchronize } from '../src/sync.mjs';
import { pendingPublication } from '../src/publish.mjs';

const config = await readConfig(process.env.DEVREL_CONFIG ?? 'config.json');
const store = await Store.open(resolve(process.env.DEVREL_DATA ?? 'data'), config);
store.config = collectionConfig(config, store.manifest);
const api = new GitHubClient(store.config, { token: process.env.DEVREL_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '' });
try {
  const pending = await pendingPublication(store.root);
  if (pending) {
    console.log(JSON.stringify({ deferred: 'publication_pending', generation: pending.generation, action: 'Resume this immutable publication before collecting more accounts.' }, null, 2));
  } else {
    const result = await synchronize(store, api);
    console.log(JSON.stringify(result, null, 2));
    if (result.stopped && result.stopped !== 'request_budget') process.exitCode = 1;
  }
} catch (error) {
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
}

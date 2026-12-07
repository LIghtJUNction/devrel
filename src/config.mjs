// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { readFile } from 'node:fs/promises';

export async function readConfig(path = 'config.json') {
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(config.repository)) throw new Error('Invalid repository owner/name');
  if (config.api !== 'https://api.github.com') throw new Error('The public crawler requires https://api.github.com');
  if (!Number.isSafeInteger(config.bucket_size) || config.bucket_size < 256 || config.bucket_size > 16384 || (config.bucket_size & (config.bucket_size - 1)) !== 0) {
    throw new Error('bucket_size must be a power of two from 256 to 16384');
  }
  for (const section of ['sync', 'storage', 'publish']) {
    if (!config[section] || typeof config[section] !== 'object') throw new Error(`Missing ${section} configuration`);
  }
  for (const name of ['max_requests', 'discovery_pages', 'hydrate_limit', 'refresh_limit', 'refresh_buckets', 'refresh_hours', 'reconcile_pages', 'reserve_requests']) {
    if (!Number.isSafeInteger(config.sync[name]) || config.sync[name] < 0) throw new Error(`Invalid sync.${name}`);
  }
  if (config.sync.max_requests < 1) throw new Error('sync.max_requests must be positive');
  const releaseFields = new Set(['max_requests', 'reserve_requests', 'discovery_pages', 'hydrate_limit', 'refresh_limit']);
  for (const [name, value] of Object.entries(config.sync.release_budget ?? {})) {
    if (!releaseFields.has(name) || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid sync.release_budget.${name}`);
  }
  for (const name of ['max_file_bytes', 'term_shard_bytes', 'max_repository_data_bytes']) {
    if (!Number.isSafeInteger(config.storage[name]) || config.storage[name] < 256) throw new Error(`Invalid storage.${name}`);
  }
  if (config.storage.term_shard_bytes > config.storage.max_file_bytes) throw new Error('Term shard limit exceeds file limit');
  if (config.storage.max_file_bytes >= 64 * 1024 * 1024) throw new Error('JSON file limit must remain below the reader 64 MiB limit');
  if (!['auto', 'pages', 'release'].includes(config.publish.mode)) throw new Error('Invalid publish.mode');
  for (const name of ['pages_budget_bytes', 'release_asset_bytes', 'max_upload_requests', 'write_interval_ms']) {
    if (!Number.isSafeInteger(config.publish[name]) || config.publish[name] < 1) throw new Error(`Invalid publish.${name}`);
  }
  if (config.publish.pages_budget_bytes >= 1024 ** 3) throw new Error('Pages budget must remain below 1 GiB');
  if (config.publish.release_asset_bytes >= 2 * 1024 ** 3) throw new Error('Release asset limit must remain below 2 GiB');
  if (config.publish.max_upload_requests > 400 || config.publish.write_interval_ms < 1000) throw new Error('Release writes require at least 1000 ms spacing and at most 400 writes per run');
  if (!Array.isArray(config.bootstrap_logins) || config.bootstrap_logins.some((login) => !/^[A-Za-z0-9-]{1,39}$/u.test(login))) {
    throw new Error('Invalid bootstrap_logins');
  }
  return config;
}

export function collectionConfig(config, manifest) {
  const usesRelease = config.publish.mode === 'release'
    || manifest.buckets.some((bucket) => bucket.path.startsWith('https://'))
    || Object.values(manifest.terms).some((path) => path.startsWith('https://'));
  if (!usesRelease) return config;
  return { ...config, sync: { ...config.sync, ...config.sync.release_budget } };
}

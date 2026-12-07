// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { bucketGrams, bucketPath, termHash } from './text.mjs';

export function encode(value) {
  return `${JSON.stringify(value)}\n`;
}

function safePath(root, relative) {
  const path = resolve(root, relative);
  if (!path.startsWith(`${resolve(root)}${sep}`)) throw new Error('Data path escapes its directory');
  return path;
}

async function readJSON(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function readDataJSON(root, path, config) {
  if (!path.startsWith('https://')) return readJSON(safePath(root, path));
  const url = new URL(path);
  if (url.origin !== 'https://github.com' || !url.pathname.startsWith(`/${config.repository}/releases/download/`)) {
    throw new Error('Data asset is outside the configured repository');
  }
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Stored data asset is unavailable (${response.status})`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > config.storage.max_file_bytes) throw new CapacityError('Stored data asset exceeds the file budget');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export class CapacityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CapacityError';
  }
}

// A journal makes a process interruption during the multi-file checkpoint
// resumable. Git publishes the completed checkpoint in one commit.
async function recover(root) {
  const journalPath = resolve(root, '.transaction.json');
  const journal = await readJSON(journalPath, null);
  if (!journal) return;
  if (!/^\.devrel-tmp-[a-f0-9-]+$/u.test(journal.staging)) throw new Error('Invalid checkpoint journal');
  for (const operation of journal.writes) {
    const source = safePath(root, `${journal.staging}/${operation.file}`);
    const target = safePath(root, operation.path);
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(source, target);
    } catch (error) {
      if (error.code !== 'ENOENT' || digest(await readFile(target)) !== operation.sha256) throw error;
    }
  }
  for (const path of journal.deletes) await rm(safePath(root, path), { force: true });
  await rm(journalPath);
  await rm(safePath(root, journal.staging), { recursive: true, force: true });
}

function initialManifest(config) {
  return {
    schema: 1,
    generation: 'empty',
    generated_at: null,
    bucket_size: config.bucket_size,
    counts: { indexed: 0, ready: 0, pending: 0, unavailable: 0 },
    sync: {
      discovery_since: 0,
      refresh_after_id: 0,
      reconcile_since: 0,
      caught_up_at: null,
      last_success_at: null,
      retry_after: null,
    },
    buckets: [],
    terms: {},
    source: { repository: `https://github.com/${config.repository}`, api: config.api },
  };
}

function describeBucket(bucket) {
  const users = bucket.users;
  const ready = users.filter((user) => user.meta.status === 'ready');
  const numbers = (field) => ready.map((user) => user.github[field]).filter((value) => Number.isSafeInteger(value) && value >= 0);
  const followers = numbers('followers');
  const repos = numbers('public_repos');
  return {
    id: bucket.id,
    count: users.length,
    ready: ready.length,
    unavailable: users.filter((user) => user.meta.status === 'unavailable').length,
    min_id: users[0]?.github.id ?? null,
    max_id: users.at(-1)?.github.id ?? null,
    path: bucketPath(bucket.id),
    min_followers: followers.length ? Math.min(...followers) : null,
    max_followers: followers.length ? Math.max(...followers) : null,
    min_repos: repos.length ? Math.min(...repos) : null,
    max_repos: repos.length ? Math.max(...repos) : null,
    bytes: Buffer.byteLength(encode(bucket)),
    user_bytes: users.reduce((sum, user) => sum + Buffer.byteLength(encode({ schema: 1, ...user })), 0),
  };
}

export class Store {
  static async open(root, config) {
    await mkdir(root, { recursive: true });
    await recover(root);
    const manifest = await readJSON(resolve(root, 'manifest.json'), initialManifest(config));
    const state = await readJSON(resolve(root, 'state.json'), { schema: 1, hydration_after_id: 0, bootstrap_done: [], term_bytes: {}, data_bytes: 0, local_data_bytes: 0 });
    if (manifest.schema !== 1 || state.schema !== 1 || manifest.bucket_size !== config.bucket_size) throw new Error('Unsupported data schema');
    if (manifest.source.repository !== `https://github.com/${config.repository}`) throw new Error('Data repository and configuration differ');
    return new Store(root, config, manifest, state);
  }

  constructor(root, config, manifest, state) {
    this.root = root;
    this.config = config;
    this.manifest = manifest;
    this.state = state;
    this.buckets = new Map();
    this.original = new Map();
    this.descriptors = new Map(manifest.buckets.map((bucket) => [bucket.id, bucket]));
    this.dirty = new Set();
    this.changedUsers = new Map();
    this.termShards = new Map();
    this.dirtyTerms = new Set();
    this.readBuckets = [];
  }

  async loadBucket(id) {
    if (!this.buckets.has(id)) {
      const descriptor = this.descriptors.get(id);
      const bucket = descriptor
        ? await readDataJSON(this.root, descriptor.path, this.config)
        : { schema: 1, id, users: [] };
      if (bucket.schema !== 1 || bucket.id !== id || !Array.isArray(bucket.users)) throw new Error('Invalid bucket data');
      this.readBuckets.push(id);
      this.original.set(id, structuredClone(bucket));
      this.buckets.set(id, bucket);
    }
    return this.buckets.get(id);
  }

  async get(id) {
    return (await this.loadBucket(Math.floor(id / this.config.bucket_size))).users.find((user) => user.github.id === id) ?? null;
  }

  async upsert(user) {
    if (!Number.isSafeInteger(user.github.id) || user.github.id < 1) throw new Error('Invalid GitHub numeric ID');
    if (!['pending', 'ready', 'unavailable'].includes(user.meta.status)) throw new Error('Invalid metadata status');
    const id = Math.floor(user.github.id / this.config.bucket_size);
    const bucket = await this.loadBucket(id);
    const index = bucket.users.findIndex((item) => item.github.id === user.github.id);
    if (index >= 0 && encode(bucket.users[index]) === encode(user)) return false;
    if (index < 0) bucket.users.push(structuredClone(user));
    else bucket.users[index] = structuredClone(user);
    bucket.users.sort((a, b) => a.github.id - b.github.id);
    this.dirty.add(id);
    this.changedUsers.set(user.github.id, structuredClone(user));
    this.descriptors.set(id, describeBucket(bucket));
    return true;
  }

  orderedBuckets(after, predicate = () => true) {
    const all = [...this.descriptors.values()].filter(predicate).sort((a, b) => a.id - b.id);
    return [...all.filter((bucket) => bucket.max_id > after), ...all.filter((bucket) => bucket.max_id <= after)];
  }

  async *records({ after = 0, status, maxBuckets = Infinity }) {
    const descriptors = [...this.descriptors.values()]
      .filter((bucket) => status !== 'pending' || bucket.count > bucket.ready + bucket.unavailable)
      .sort((a, b) => a.id - b.id);
    const visited = new Set();
    for (const wrap of [false, true]) {
      for (const descriptor of descriptors) {
        if (!wrap && descriptor.max_id <= after) continue;
        if (wrap && descriptor.min_id > after) continue;
        if (!visited.has(descriptor.id) && visited.size >= maxBuckets) return;
        visited.add(descriptor.id);
        const bucket = await this.loadBucket(descriptor.id);
        for (const user of bucket.users) {
          if ((user.github.id <= after) !== wrap) continue;
          if (!status || user.meta.status === status) yield user;
        }
      }
    }
  }

  termPrefix(term) {
    const hash = termHash(term);
    const keys = Object.keys(this.manifest.terms);
    const exact = keys.filter((key) => hash.startsWith(key)).sort((a, b) => b.length - a.length)[0];
    if (exact) return exact;
    let length = 2;
    while (keys.some((key) => key.length > length && key.startsWith(hash.slice(0, length)))) length += 1;
    return hash.slice(0, length);
  }

  async loadTerm(prefix) {
    if (!this.termShards.has(prefix)) {
      const path = this.manifest.terms[prefix];
      const shard = path ? await readDataJSON(this.root, path, this.config) : { schema: 1, terms: {} };
      if (shard.schema !== 1 || typeof shard.terms !== 'object' || !shard.terms) throw new Error('Invalid term shard');
      this.termShards.set(prefix, shard);
    }
    return this.termShards.get(prefix);
  }

  async setTermBucket(term, id, present) {
    const prefix = this.termPrefix(term);
    const shard = await this.loadTerm(prefix);
    const ids = new Set(shard.terms[term] ?? []);
    if (present) ids.add(id);
    else ids.delete(id);
    if (ids.size) shard.terms[term] = [...ids].sort((a, b) => a - b);
    else delete shard.terms[term];
    this.dirtyTerms.add(prefix);
    this.manifest.terms[prefix] ??= `terms/${prefix.slice(0, 2)}/${prefix}.json`;
  }

  async checkpoint(now) {
    const writes = new Map();
    const deletes = new Set();
    for (const id of this.dirty) {
      const bucket = this.buckets.get(id);
      const before = bucketGrams(this.original.get(id).users);
      const after = bucketGrams(bucket.users);
      for (const term of before) if (!after.has(term)) await this.setTermBucket(term, id, false);
      for (const term of after) if (!before.has(term)) await this.setTermBucket(term, id, true);
      writes.set(bucketPath(id), encode(bucket));
    }
    const pending = [...this.dirtyTerms];
    while (pending.length) {
      const prefix = pending.shift();
      const shard = this.termShards.get(prefix);
      const oldPath = this.manifest.terms[prefix];
      if (Object.keys(shard.terms).length === 0) {
        if (oldPath && !oldPath.startsWith('https://')) deletes.add(oldPath);
        delete this.manifest.terms[prefix];
        delete this.state.term_bytes[prefix];
        continue;
      }
      shard.terms = Object.fromEntries(Object.entries(shard.terms).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
      const content = encode(shard);
      if (Buffer.byteLength(content) > this.config.storage.term_shard_bytes && prefix.length < 64) {
        if (oldPath && !oldPath.startsWith('https://')) deletes.add(oldPath);
        delete this.manifest.terms[prefix];
        delete this.state.term_bytes[prefix];
        const children = new Map();
        for (const [term, ids] of Object.entries(shard.terms)) {
          const child = termHash(term).slice(0, prefix.length + 1);
          if (!children.has(child)) children.set(child, { schema: 1, terms: {} });
          children.get(child).terms[term] = ids;
        }
        for (const [child, value] of children) {
          this.termShards.set(child, value);
          this.manifest.terms[child] = `terms/${child.slice(0, 2)}/${child}.json`;
          pending.push(child);
        }
        continue;
      }
      const path = `terms/${prefix.slice(0, 2)}/${prefix}.json`;
      this.manifest.terms[prefix] = path;
      this.state.term_bytes[prefix] = Buffer.byteLength(content);
      writes.set(path, content);
    }

    this.manifest.buckets = [...this.descriptors.values()].sort((a, b) => a.id - b.id);
    this.manifest.terms = Object.fromEntries(Object.entries(this.manifest.terms).sort(([a], [b]) => a.localeCompare(b)));
    this.manifest.counts = this.manifest.buckets.reduce((counts, bucket) => ({
      indexed: counts.indexed + bucket.count,
      ready: counts.ready + bucket.ready,
      pending: counts.pending + bucket.count - bucket.ready - bucket.unavailable,
      unavailable: counts.unavailable + bucket.unavailable,
    }), { indexed: 0, ready: 0, pending: 0, unavailable: 0 });
    this.manifest.generated_at = now;
    this.manifest.generation = digest(encode({
      previous: this.manifest.generation,
      sync: this.manifest.sync,
      generated_at: now,
      changes: [...writes].map(([path, content]) => [path, digest(content)]),
    })).slice(0, 24);
    this.state.data_bytes = this.manifest.buckets.reduce((sum, bucket) => sum + bucket.bytes, 0)
      + Object.values(this.state.term_bytes).reduce((sum, bytes) => sum + bytes, 0);
    this.state.local_data_bytes = this.manifest.buckets.filter((bucket) => !bucket.path.startsWith('https://')).reduce((sum, bucket) => sum + bucket.bytes, 0)
      + Object.entries(this.state.term_bytes).filter(([prefix]) => !this.manifest.terms[prefix].startsWith('https://')).reduce((sum, [, bytes]) => sum + bytes, 0);
    writes.set('manifest.json', encode(this.manifest));
    writes.set('state.json', encode(this.state));

    for (const [path, content] of writes) {
      if (Buffer.byteLength(content) > this.config.storage.max_file_bytes) throw new CapacityError(`File budget exceeded: ${path}`);
    }
    const totalBytes = this.state.data_bytes + Buffer.byteLength(writes.get('manifest.json')) + Buffer.byteLength(writes.get('state.json'));
    const localBytes = this.state.local_data_bytes + Buffer.byteLength(writes.get('manifest.json')) + Buffer.byteLength(writes.get('state.json'));
    if (localBytes > this.config.storage.max_repository_data_bytes) throw new CapacityError(`Repository data budget exceeded: ${localBytes} bytes`);

    const staging = `.devrel-tmp-${randomUUID()}`;
    await mkdir(safePath(this.root, staging));
    const operations = [];
    for (const [path, content] of writes) {
      const file = String(operations.length).padStart(8, '0');
      await writeFile(safePath(this.root, `${staging}/${file}`), content);
      operations.push({ path, file, sha256: digest(content) });
    }
    const journal = { staging, writes: operations, deletes: [...deletes].filter((path) => !writes.has(path)) };
    const journalTemporary = safePath(this.root, `${staging}/journal.json`);
    await writeFile(journalTemporary, encode(journal));
    await rename(journalTemporary, resolve(this.root, '.transaction.json'));
    await recover(this.root);
    return { files_written: writes.size, files_removed: journal.deletes.length, data_bytes: totalBytes, local_data_bytes: localBytes, buckets_read: [...this.readBuckets] };
  }
}

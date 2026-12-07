// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { bucketPath, sparseUserPath } from './text.mjs';
import { CapacityError, encode, readDataJSON, Store } from './store.mjs';

const execute = promisify(execFile);

function filesInManifest(manifest) {
  return [
    ...manifest.buckets.map((bucket) => ({ kind: 'bucket', key: bucket.id, path: bucket.path, logical: bucketPath(bucket.id) })),
    ...Object.entries(manifest.terms).map(([prefix, path]) => ({ kind: 'term', key: prefix, path, logical: `terms/${prefix.slice(0, 2)}/${prefix}.json` })),
  ];
}

export function pagesManifest(manifest) {
  const prefix = `snapshots/${manifest.generation}/`;
  return {
    ...manifest,
    buckets: manifest.buckets.map((bucket) => ({ ...bucket, path: `${prefix}${bucketPath(bucket.id)}` })),
    terms: Object.fromEntries(Object.keys(manifest.terms).map((shard) => [shard, `${prefix}terms/${shard.slice(0, 2)}/${shard}.json`])),
  };
}

export function publicationMode(manifest, state, config) {
  const pageManifest = pagesManifest(manifest);
  const bytes = state.data_bytes + manifest.buckets.reduce((sum, bucket) => sum + bucket.user_bytes, 0) + Buffer.byteLength(encode(pageManifest));
  const external = filesInManifest(manifest).some((file) => file.path.startsWith('https://'));
  const requested = config.publish.mode;
  if (requested === 'pages' && bytes > config.publish.pages_budget_bytes) throw new CapacityError(`Pages budget exceeded: ${bytes} bytes`);
  return { mode: requested === 'auto' ? (external || bytes > config.publish.pages_budget_bytes ? 'release' : 'pages') : requested, bytes };
}

export async function pendingPublication(dataRoot) {
  try {
    return JSON.parse(await readFile(resolve(dataRoot, 'publication.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function command(args) {
  const result = await execute('gh', args, { maxBuffer: 8 * 1024 * 1024 });
  return result.stdout;
}

async function uploadLocalAssets(files, manifest, config, stagingRoot, run = command) {
  await mkdir(stagingRoot, { recursive: true });
  const result = new Map();
  let writes = 0;
  let lastWrite = 0;
  async function mutate(args) {
    if (writes >= config.publish.max_upload_requests) throw new Error('Release write budget reached; the next scheduled run resumes this snapshot');
    const wait = config.publish.write_interval_ms - (Date.now() - lastWrite);
    if (wait > 0) await delay(wait);
    writes += 1;
    lastWrite = Date.now();
    return run(args);
  }
  for (let start = 0; start < files.length; start += 400) {
    const group = files.slice(start, start + 400);
    const tag = `data-${manifest.generation}-${Math.floor(start / 400)}`;
    let release;
    try {
      release = JSON.parse(await run(['api', `repos/${config.repository}/releases/tags/${tag}`]));
    } catch {
      await mutate(['release', 'create', tag, '--repo', config.repository, '--target', process.env.GITHUB_SHA || 'main', '--title', `DevRel data ${manifest.generation}`, '--notes', 'Public GitHub metadata and search-index JSON. The manifest identifies the active assets.', '--prerelease']);
      release = JSON.parse(await run(['api', `repos/${config.repository}/releases/tags/${tag}`]));
    }
    const existing = new Set((await run(['api', `repos/${config.repository}/releases/${release.id}/assets`, '--paginate', '--jq', '.[].name'])).split('\n').filter(Boolean));
    for (const file of group) {
      const content = await readFile(file.absolute);
      if (content.length > config.publish.release_asset_bytes) throw new CapacityError(`Release JSON asset budget exceeded: ${file.logical}`);
      const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);
      const name = `${file.kind}-${file.key}-${hash}.json`;
      if (!existing.has(name)) {
        const staged = resolve(stagingRoot, name);
        await writeFile(staged, content);
        await mutate(['release', 'upload', tag, staged, '--repo', config.repository]);
        await rm(staged);
      }
      result.set(file.path, `https://github.com/${config.repository}/releases/download/${tag}/${name}`);
    }
  }
  return result;
}

export async function publish(dataRoot, outputRoot, config, options = {}) {
  const output = resolve(outputRoot);
  if (output === resolve('.') || resolve(dataRoot) === output || resolve(dataRoot).startsWith(output + sep)) throw new Error('Output directory contains source data');
  const store = await Store.open(dataRoot, config);
  let manifest = structuredClone(store.manifest);
  const decision = publicationMode(manifest, store.state, config);
  const files = filesInManifest(manifest);
  const pending = await pendingPublication(dataRoot);
  if (pending) decision.mode = 'release';
  if (pending && pending.generation !== manifest.generation && files.some((file) => !file.path.startsWith('https://'))) {
    throw new Error('Data changed while an immutable publication was pending');
  }
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  let outputBytes = 0;
  async function outputJSON(path, value) {
    const content = encode(value);
    const bytes = Buffer.byteLength(content);
    if (bytes > config.storage.max_file_bytes) throw new CapacityError(`Published JSON file budget exceeded: ${path}`);
    if (outputBytes + bytes > config.publish.pages_budget_bytes) throw new CapacityError('Published Pages artifact exceeds its byte budget');
    const target = resolve(outputRoot, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
    outputBytes += bytes;
  }
  if (decision.mode === 'pages') {
    const publicManifest = pagesManifest(manifest);
    const prefix = `snapshots/${manifest.generation}/`;
    for (const file of files) {
      const value = await readDataJSON(dataRoot, file.path, config);
      await outputJSON(`${prefix}${file.logical}`, value);
      if (file.kind === 'bucket') {
        for (const user of value.users) await outputJSON(`${prefix}${sparseUserPath(user.github.id)}`, { schema: 1, ...user });
      }
    }
    await outputJSON('manifest.json', publicManifest);
    return { mode: 'pages', generation: manifest.generation, pages_bytes: outputBytes, assets_uploaded: 0 };
  }

  const local = files.filter((file) => !file.path.startsWith('https://')).map((file) => ({ ...file, absolute: resolve(dataRoot, file.path) }));
  for (const file of local) {
    const size = (await stat(file.absolute)).size;
    if (size > config.publish.release_asset_bytes) throw new CapacityError(`Release JSON asset budget exceeded: ${file.logical}`);
  }
  if (local.length) {
    // Keep this snapshot stable across scheduled runs while an upload is
    // incomplete. Already uploaded immutable assets are reused on retry.
    if (!pending) {
      const temporary = resolve(dataRoot, `.devrel-tmp-${randomUUID()}`);
      await writeFile(temporary, encode({ schema: 1, generation: manifest.generation, local_paths: local.map((file) => file.path) }));
      await rename(temporary, resolve(dataRoot, 'publication.json'));
    }
    const upload = options.uploadAssets ?? ((items, snapshot, settings) => uploadLocalAssets(items, snapshot, settings, resolve('out/release-assets'), options.run));
    const urls = await upload(local, manifest, config);
    for (const file of local) {
      const url = urls.get(file.path);
      if (!url || !url.startsWith(`https://github.com/${config.repository}/releases/download/`)) throw new Error('Release publisher did not return a repository asset URL');
    }
    manifest.buckets = manifest.buckets.map((bucket) => ({ ...bucket, path: urls.get(bucket.path) ?? bucket.path }));
    manifest.terms = Object.fromEntries(Object.entries(manifest.terms).map(([key, path]) => [key, urls.get(path) ?? path]));
    store.manifest = manifest;
    store.descriptors = new Map(manifest.buckets.map((bucket) => [bucket.id, bucket]));
    await store.checkpoint(options.now ?? new Date().toISOString());
    manifest = structuredClone(store.manifest);
    // Each source path is replaced by its immutable uploaded asset first. A
    // crash during cleanup leaves redundant local files, never missing data.
    for (const file of local) await rm(file.absolute, { force: true });
  }
  if (pending && local.length === 0) {
    for (const path of pending.local_paths) {
      if (!/^(buckets|terms)\/[a-f0-9/]+\.json$/u.test(path)) throw new Error('Invalid pending publication path');
      await rm(resolve(dataRoot, path), { force: true });
    }
  }
  await rm(resolve(dataRoot, 'publication.json'), { force: true });
  await outputJSON('manifest.json', manifest);
  return { mode: 'release', generation: manifest.generation, pages_bytes: outputBytes, assets_uploaded: local.length };
}

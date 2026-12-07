// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { nextSince, StopSync } from './github.mjs';

const STRINGS = ['login', 'type', 'avatar_url', 'html_url', 'name', 'bio', 'company', 'location', 'blog', 'created_at', 'updated_at'];
const NUMBERS = ['public_repos', 'public_gists', 'followers', 'following'];
const LIST_FIELDS = ['login', 'type', 'avatar_url', 'html_url'];

export function publicProfile(value, expectedID = null) {
  if (!value || !Number.isSafeInteger(value.id) || value.id < 1 || (expectedID !== null && value.id !== expectedID)) throw new Error('GitHub profile numeric ID mismatch');
  // Preserve underscores returned for public historical accounts.
  if (typeof value.login !== 'string' || value.login.length > 100 || !/^[A-Za-z0-9_-]+(?:\[bot\])?$/u.test(value.login)) throw new Error('Invalid GitHub login');
  const github = { id: value.id };
  for (const field of STRINGS) github[field] = typeof value[field] === 'string' ? value[field] : null;
  for (const field of NUMBERS) github[field] = Number.isSafeInteger(value[field]) && value[field] >= 0 ? value[field] : null;
  return github;
}

function metadata(api, id) {
  return { status: 'pending', source_url: `${api}/user/${id}`, checked_at: null, fetched_at: null, etag: null };
}

async function ingestListing(store, values) {
  for (const value of values) {
    const listed = publicProfile(value);
    const previous = await store.get(listed.id);
    if (!previous) {
      await store.upsert({ github: listed, meta: metadata(store.config.api, listed.id) });
    } else {
      const github = { ...previous.github };
      for (const field of LIST_FIELDS) github[field] = listed[field];
      await store.upsert({ ...previous, github });
    }
  }
}

async function discover(store, api, count, field, now) {
  for (let page = 0; page < count; page += 1) {
    const since = store.manifest.sync[field];
    const response = await api.get(`/users?since=${since}&per_page=100`);
    if (response.status !== 200 || !Array.isArray(response.data)) throw new Error('GitHub discovery did not return a user list');
    const ids = response.data.map((value) => publicProfile(value).id);
    if (ids.some((id) => id <= since)) throw new Error('GitHub discovery returned an ID before its cursor');
    if (!ids.length) {
      if (field === 'discovery_since') store.manifest.sync.caught_up_at = now;
      else store.manifest.sync[field] = 0;
      return;
    }
    const next = nextSince(response.link, since, store.config.api) ?? Math.max(...ids);
    if (next < Math.max(...ids)) throw new Error('GitHub pagination cursor precedes returned users');
    await ingestListing(store, response.data);
    store.manifest.sync[field] = next;
    if (field === 'discovery_since') store.manifest.sync.caught_up_at = null;
  }
}

async function refreshOne(store, api, user, now) {
  const response = await api.get(`/user/${user.github.id}`, { etag: user.meta.etag });
  if (response.status === 304) {
    if (!user.meta.etag || user.meta.status !== 'ready') throw new Error('GitHub returned 304 without a usable saved profile');
    await store.upsert({ ...user, meta: { ...user.meta, checked_at: now, etag: response.etag ?? user.meta.etag } });
    return;
  }
  if (response.status === 404) {
    await store.upsert({ ...user, meta: { ...user.meta, status: 'unavailable', checked_at: now, etag: null } });
    return;
  }
  if (response.status !== 200) throw new Error('Unexpected profile response');
  const github = publicProfile(response.data, user.github.id);
  await store.upsert({ github, meta: { ...metadata(store.config.api, github.id), status: 'ready', checked_at: now, fetched_at: now, etag: response.etag } });
}

export async function synchronize(store, api, { now = new Date().toISOString() } = {}) {
  if (store.manifest.sync.retry_after && Date.parse(store.manifest.sync.retry_after) > Date.parse(now)) {
    return { deferred: 'retry_after', requests: api.requests ?? 0, counts: store.manifest.counts, sync: store.manifest.sync, generation: store.manifest.generation };
  }
  let stopped = null;
  let failure = null;
  store.manifest.sync.retry_after = null;
  try {
    for (const login of store.config.bootstrap_logins) {
      if (store.state.bootstrap_done.includes(login.toLowerCase())) continue;
      const response = await api.get(`/users/${login}`);
      if (response.status !== 200) throw new Error(`Bootstrap account is unavailable: ${login}`);
      const github = publicProfile(response.data);
      await store.upsert({ github, meta: { ...metadata(store.config.api, github.id), status: 'ready', checked_at: now, fetched_at: now, etag: response.etag } });
      store.state.bootstrap_done.push(login.toLowerCase());
    }
    await discover(store, api, store.config.sync.discovery_pages, 'discovery_since', now);
    let hydrated = 0;
    for await (const user of store.records({ after: store.state.hydration_after_id, status: 'pending' })) {
      if (hydrated >= store.config.sync.hydrate_limit) break;
      await refreshOne(store, api, user, now);
      store.state.hydration_after_id = user.github.id;
      hydrated += 1;
    }
    let refreshed = 0;
    const dueBefore = Date.parse(now) - store.config.sync.refresh_hours * 3600_000;
    for await (const user of store.records({ after: store.manifest.sync.refresh_after_id, maxBuckets: store.config.sync.refresh_buckets })) {
      if (refreshed >= store.config.sync.refresh_limit) break;
      if (user.meta.status !== 'pending' && (!user.meta.checked_at || Date.parse(user.meta.checked_at) <= dueBefore)) {
        await refreshOne(store, api, user, now);
        refreshed += 1;
      }
      store.manifest.sync.refresh_after_id = user.github.id;
    }
    await discover(store, api, store.config.sync.reconcile_pages, 'reconcile_since', now);
    store.manifest.sync.last_success_at = now;
  } catch (error) {
    if (error instanceof StopSync) {
      stopped = error.reason;
      store.manifest.sync.retry_after = error.retryAfter;
    } else {
      failure = error;
    }
  }
  const checkpoint = await store.checkpoint(now);
  if (failure) throw failure;
  return { ...checkpoint, requests: api.requests ?? null, stopped, counts: store.manifest.counts, sync: store.manifest.sync, generation: store.manifest.generation };
}

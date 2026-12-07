// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
export class StopSync extends Error {
  constructor(reason, retryAfter = null) {
    super(reason);
    this.name = 'StopSync';
    this.reason = reason;
    this.retryAfter = retryAfter;
  }
}

function retryTime(headers, now) {
  const retry = headers.get('retry-after');
  if (retry && /^\d+$/u.test(retry)) return new Date(now + Number(retry) * 1000).toISOString();
  if (retry && Number.isFinite(Date.parse(retry))) return new Date(retry).toISOString();
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset * 1000 > now) return new Date(reset * 1000).toISOString();
  return new Date(now + 3600_000).toISOString();
}

export function nextSince(link, current, api) {
  const next = String(link ?? '').split(',').find((part) => /;\s*rel="next"/u.test(part));
  if (!next) return null;
  const match = next.match(/<([^>]+)>/u);
  if (!match) throw new Error('Invalid GitHub pagination link');
  const url = new URL(match[1]);
  if (url.origin !== api || url.pathname !== '/users') throw new Error('Unexpected GitHub pagination destination');
  const value = Number(url.searchParams.get('since'));
  if (!Number.isSafeInteger(value) || value <= current) throw new Error('Non-advancing GitHub discovery cursor');
  return value;
}

export class GitHubClient {
  constructor(config, { token = '', fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.config = config;
    this.token = token;
    this.fetch = fetchImpl;
    this.now = now;
    this.requests = 0;
    this.remaining = null;
    this.resetAt = null;
  }

  async get(path, { etag = null } = {}) {
    if (this.requests >= this.config.sync.max_requests) throw new StopSync('request_budget', new Date(this.now() + 3600_000).toISOString());
    if (this.remaining !== null && this.remaining <= this.config.sync.reserve_requests) throw new StopSync('rate_limit', this.resetAt);
    const url = new URL(path, this.config.api);
    if (url.origin !== 'https://api.github.com' || !/^\/(users(?:\/[^/]+)?|user\/\d+)$/u.test(url.pathname)) {
      throw new Error('Unsupported public GitHub API path');
    }
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': this.config.api_version,
      'User-Agent': 'LIghtJUNction-DevRel/0.1',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (etag) headers['If-None-Match'] = etag;
    this.requests += 1;
    let response;
    try {
      response = await this.fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new StopSync('network_error', new Date(this.now() + 3600_000).toISOString());
    }
    const remaining = response.headers.get('x-ratelimit-remaining');
    if (remaining !== null && /^\d+$/u.test(remaining)) this.remaining = Number(remaining);
    this.resetAt = retryTime(response.headers, this.now());
    if (response.status === 403 || response.status === 429) throw new StopSync(`github_${response.status}`, this.resetAt);
    if (response.status >= 500) throw new StopSync(`github_${response.status}`, new Date(this.now() + 3600_000).toISOString());
    if (response.status === 401) throw new Error('GitHub rejected the configured credential (401)');
    if (![200, 304, 404].includes(response.status)) throw new Error(`Unexpected GitHub response (${response.status})`);
    return {
      status: response.status,
      data: response.status === 200 ? await response.json() : null,
      etag: response.headers.get('etag'),
      link: response.headers.get('link'),
    };
  }
}

// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { matchingTermShard, normalize, queryGrams, SEARCH_FIELDS } from './text.mjs';

// Reference candidate lookup. Callers still verify the original fields in
// each candidate bucket; a bucket-level gram match is only a coarse filter.
export async function candidateBuckets(manifest, query, read) {
  const terms = queryGrams(query);
  if (!terms.length) return manifest.buckets.map((bucket) => bucket.id);
  const cache = new Map();
  let candidates = null;
  for (const term of terms) {
    const prefix = matchingTermShard(term, manifest.terms);
    if (!prefix) return [];
    if (!cache.has(prefix)) cache.set(prefix, await read(manifest.terms[prefix]));
    const ids = new Set(cache.get(prefix).terms[term] ?? []);
    candidates = candidates === null ? ids : new Set([...candidates].filter((id) => ids.has(id)));
    if (!candidates.size) return [];
  }
  return [...candidates].sort((a, b) => a - b);
}

export function matchesText(user, query) {
  const tokens = normalize(query).split(/\p{White_Space}+/u).filter(Boolean);
  return tokens.every((token) => SEARCH_FIELDS.some((field) => normalize(user.github[field]).includes(token)));
}

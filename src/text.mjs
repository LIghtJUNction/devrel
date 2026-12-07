// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { createHash } from 'node:crypto';

export const SEARCH_FIELDS = ['login', 'name', 'bio', 'company', 'location', 'blog', 'type'];

// Unicode simple lowercase, one output code point per input code point. Taking
// the first code point of a lowercase expansion matches Go's unicode.ToLower.
// Per-code-point conversion avoids context-sensitive final-sigma substitution.
export function normalize(value) {
  return Array.from(String(value ?? ''), (letter) => Array.from(letter.toLowerCase())[0]).join('');
}

export function grams(value, lengths = [1, 2, 3]) {
  const letters = Array.from(normalize(value));
  const result = new Set();
  for (const length of lengths) {
    for (let i = 0; i + length <= letters.length; i += 1) {
      result.add(letters.slice(i, i + length).join(''));
    }
  }
  return result;
}

export function userGrams(user) {
  const result = new Set();
  for (const field of SEARCH_FIELDS) {
    for (const gram of grams(user.github[field])) result.add(gram);
  }
  return result;
}

export function bucketGrams(users) {
  const result = new Set();
  for (const user of users) {
    for (const gram of userGrams(user)) result.add(gram);
  }
  return result;
}

export function termHash(term) {
  return createHash('sha256').update(term, 'utf8').digest('hex');
}

export function queryGrams(value) {
  const tokens = normalize(value).split(/\p{White_Space}+/u).filter(Boolean);
  return [...new Set(tokens.flatMap((token) => [...grams(token, [Math.min(3, Array.from(token).length)])]))];
}

export function matchingTermShard(term, shards) {
  const hash = termHash(term);
  return Object.keys(shards).filter((prefix) => hash.startsWith(prefix)).sort((a, b) => b.length - a.length)[0] ?? null;
}

export function bucketPath(id) {
  const name = String(id).padStart(9, '0');
  return `buckets/${name.slice(0, -3)}/${name}.json`;
}

export function sparseUserPath(id) {
  const name = String(id);
  if (name.length === 1) return `users/1/${name}.json`;
  if (name.length === 2) return `users/2/${name}.json`;
  if (name.length === 3) return `users/3/${name[0]}/${name}.json`;
  return `users/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}.json`;
}

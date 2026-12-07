// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForPagesArtifact } from '../scripts/wait-pages-artifact.mjs';

const config = { repository: 'LIghtJUNction/devrel', runID: '123456', artifactID: '16108892628', token: 'test-token' };
const current = { id: 16108892628, name: 'github-pages', expired: false };

test('Pages waits for the exact uploaded artifact to become visible in the current run', async () => {
  const replies = [[], [{ ...current, id: current.id - 1 }], [current]];
  let elapsed = 0;
  let calls = 0;
  const artifact = await waitForPagesArtifact(config, {
    now: () => elapsed,
    sleep: async (ms) => { assert.equal(ms, 5_000); elapsed += ms; },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/LIghtJUNction/devrel/actions/runs/123456/artifacts?name=github-pages&per_page=100');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => ({ artifacts: replies[calls++] }) };
    },
  });
  assert.deepEqual(artifact, current);
  assert.equal(calls, 3);
  assert.equal(elapsed, 10_000);
});

test('Pages visibility timeout is bounded to 60 seconds and rejects wrong-name or expired artifacts', async () => {
  let elapsed = 0;
  let calls = 0;
  await assert.rejects(waitForPagesArtifact(config, {
    now: () => elapsed,
    sleep: async (ms) => { elapsed += ms; },
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, json: async () => ({ artifacts: [{ ...current, name: 'other' }, { ...current, expired: true }] }) };
    },
  }), /not visible.*within 60 seconds/u);
  assert.equal(elapsed, 60_000);
  assert.equal(calls, 12);
});

test('Pages visibility does not mask a GitHub permission failure', async () => {
  await assert.rejects(waitForPagesArtifact(config, {
    fetchImpl: async () => ({ ok: false, status: 403 }),
    sleep: async () => { throw new Error('A permission failure should not be retried'); },
  }), /HTTP 403/u);
});

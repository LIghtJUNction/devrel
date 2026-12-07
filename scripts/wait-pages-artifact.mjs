// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const WAIT_MS = 60_000;
const INTERVAL_MS = 5_000;

export async function waitForPagesArtifact({ repository, runID, artifactID, token }, { fetchImpl = fetch, now = Date.now, sleep = delay } = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository ?? '')
      || !/^[1-9][0-9]*$/u.test(runID ?? '') || !/^[1-9][0-9]*$/u.test(artifactID ?? '') || !token) {
    throw new Error('The repository, run ID, uploaded artifact ID and GitHub token are required');
  }
  const deadline = now() + WAIT_MS;
  const signal = AbortSignal.timeout(WAIT_MS);
  const url = `https://api.github.com/repos/${repository}/actions/runs/${runID}/artifacts?name=github-pages&per_page=100`;
  try {
    while (now() < deadline) {
      const response = await fetchImpl(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2026-03-10',
        },
        signal,
        redirect: 'error',
      });
      if (!response.ok) throw new Error(`GitHub artifact listing returned HTTP ${response.status}`);
      const body = await response.json();
      if (!Array.isArray(body.artifacts)) throw new Error('GitHub artifact listing did not return an artifacts array');
      const artifact = body.artifacts.find((value) => String(value.id) === String(artifactID)
        && value.name === 'github-pages' && value.expired === false);
      if (artifact && now() < deadline) return artifact;
      const remaining = deadline - now();
      if (remaining > 0) await sleep(Math.min(INTERVAL_MS, remaining), undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  throw new Error(`Pages artifact ${artifactID} was not visible in run ${runID} within 60 seconds`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const artifact = await waitForPagesArtifact({
      repository: process.env.GITHUB_REPOSITORY,
      runID: process.env.GITHUB_RUN_ID,
      artifactID: process.env.PAGES_ARTIFACT_ID,
      token: process.env.GH_TOKEN,
    });
    console.log(`The current github-pages artifact ${artifact.id} is visible; deployment may proceed.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

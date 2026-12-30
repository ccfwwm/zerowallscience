import assert from 'node:assert/strict'
import { test } from 'node:test'
import { promotionPolicy, verifyExpeditedRun } from './promotion-policy.mjs'

const release = { isDraft: false, isPrerelease: true, publishedAt: '2026-12-30T00:00:00Z' }
const now = Date.parse(release.publishedAt)
const run = {
  id: 52796323176, repository: { full_name: 'ccfwwm/zerowallscience' }, head_branch: 'main',
  head_sha: 'f33999eb6eeba05e1c08abec5890ccb91e6d8569', path: '.github/workflows/zerowall-release.yml',
  event: 'workflow_dispatch', conclusion: 'success',
}
const jobs = [
  'build (windows-2025, win-x64)', 'build (ubuntu-24.04, linux-x64)',
  'import-macos (mac-arm64)', 'import-macos (mac-x64)', 'plugins', 'publish',
].map(name => ({ name, run_attempt: 1, run_id: run.id, head_sha: run.head_sha, conclusion: 'success' }))

test('only the specified candidate uses the pinned build instead of the publication commit', () => {
  assert.deepEqual(promotionPolicy('9.3.1', 'v9.3.1-rc.4', 'publisher', release, now), { commit: run.head_sha, runId: run.id })
  for (const [version, tag] of [['9.3.1', 'v9.3.1-rc.5'], ['9.3.2', 'v9.3.2-rc.4'], ['9.3.2', 'v9.3.1-rc.4']]) {
    assert.throws(() => promotionPolicy(version, tag, 'source', release, now + 48 * 3600_000 - 1), /48 hours/)
    assert.deepEqual(promotionPolicy(version, tag, 'source', release, now + 48 * 3600_000), { commit: 'source' })
  }
})

test('expedited candidates still require a published prerelease and a valid publication time', () => {
  for (const change of [{ isDraft: true }, { isPrerelease: false }, { publishedAt: 'invalid' }, { publishedAt: '2099-01-01' }]) {
    assert.throws(() => promotionPolicy('9.3.1', 'v9.3.1-rc.4', 'publisher', { ...release, ...change }, now), /published/)
  }
})

test('missing, skipped, unsuccessful, and unrelated jobs cannot authorize promotion', () => {
  const signed = { runId: run.id, commit: run.head_sha }
  verifyExpeditedRun({ ...run, conclusion: 'cancelled' }, jobs.slice(0, 2))
  verifyExpeditedRun(run, jobs.slice(2), signed)
  assert.throws(() => verifyExpeditedRun({ ...run, conclusion: 'cancelled' }, jobs, signed), /workflow/)
  assert.throws(() => verifyExpeditedRun(run, jobs, { ...signed, runId: 1 }), /workflow/)
  for (const change of [{ id: 1 }, { head_branch: 'other' }, { path: 'other' }, { head_sha: 'other' },
    { conclusion: null }, { event: 'push' }, { repository: { full_name: 'other/project' } }]) {
    assert.throws(() => verifyExpeditedRun({ ...run, ...change }, jobs), /workflow/)
  }
  for (const job of jobs) {
    const candidate = job.name.startsWith('build (') ? undefined : signed
    assert.throws(() => verifyExpeditedRun(run, jobs.filter(item => item !== job), candidate), /job/)
    for (const change of [{ conclusion: 'skipped' }, { conclusion: 'failure' }, { run_id: 1 }, { head_sha: 'other' }]) {
      assert.throws(() => verifyExpeditedRun(run, [...jobs, { ...job, ...change, run_attempt: 2 }], candidate), /job/)
    }
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { promotionPolicy, reviewedInstallers, verifyExpeditedRun } from './promotion-policy.mjs'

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

test('public candidates can proceed immediately and only the pinned revision changes the source', () => {
  assert.deepEqual(promotionPolicy('9.3.1', 'v9.3.1-rc.4', 'publisher', release, now), { commit: run.head_sha, runId: run.id })
  for (const [version, tag] of [['9.3.1', 'v9.3.1-rc.5'], ['9.3.2', 'v9.3.2-rc.4'], ['9.3.2', 'v9.3.1-rc.4']]) {
    assert.deepEqual(promotionPolicy(version, tag, 'source', release, now), { commit: 'source' })
  }
})

test('expedited candidates still require a published prerelease and a valid publication time', () => {
  for (const change of [{ isDraft: true }, { isPrerelease: false }, { publishedAt: 'invalid' }, { publishedAt: '2099-01-01' }]) {
    assert.throws(() => promotionPolicy('9.4.0', 'v9.4.0-rc.1', 'publisher', { ...release, ...change }, now), /published/)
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

test('only the reviewed installers and exact plugin build qualify for staged publication', () => {
  const request = { desktop: '9.3.2', run: 53016379206, archiveRun: 53109301774,
    archiveDigest: 'sha256:37add39a1cff2ef1606b587bc1ccb67bda954f774f72ac78f22edc1567b6b01e' }
  const files = {
    'zerowall-science-9.3.2-mac-arm64.dmg': '8515699c3287021a69b021d808c37fd7a4cfba2117db14d3c5c92482280b179f',
    'zerowall-science-9.3.2-mac-x64.dmg': '940b38e92a19f99617351cffddee57be1438526e3e0840713b3e1f725718e409',
    'zerowall-science-9.3.2-win-x64.exe': 'c292827303b7b299eddec1586c6aa073ad5893ce810a19a4429000d31ab9c49b',
    'zerowall-science-9.3.2-linux-x64.AppImage': '752e9a417e122b93971ffdbbf5a2a87b3943786045e30e83b876f7942c1f064b',
  }
  const input = { version: '9.3.2', tag: 'v9.3.2-rc.1', request, files }
  assert.deepEqual(reviewedInstallers(input), Object.keys(files))
  for (const change of [{ version: '9.3.3' }, { tag: 'v9.3.2-rc.2' }]) {
    assert.throws(() => reviewedInstallers({ ...input, ...change }), /Unapproved/)
  }
  for (const field of Object.keys(request)) {
    assert.throws(() => reviewedInstallers({ ...input, request: { ...request, [field]: null } }), /Unapproved/)
  }
  for (const name of Object.keys(files)) {
    assert.throws(() => reviewedInstallers({ ...input, files: { ...files, [name]: '0'.repeat(64) } }), /SHA256SUMS/)
  }
})

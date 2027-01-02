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
  const request = { desktop: '9.3.4', run: 53186163604, archiveRun: 53240249994,
    archiveDigest: 'sha256:a218c78a6c2c08bd66f13524b88e5053b82db189dc94809f0603ceb7d068217d' }
  const installers = {
    'zerowall-science-9.3.4-mac-arm64.dmg': '057f1954d3129567043f841ca735e72fd79d0b866d1f98c1474ffb7d370fa463',
    'zerowall-science-9.3.4-mac-x64.dmg': '8c6816a1874d62386dc851e28f3b797eafd09be7fd1e7dacbd0d92e0dc2188a4',
    'zerowall-science-9.3.4-win-x64.exe': '1f13d0c7d82b3203f825d28222a90f06a8eb497f38a15b58bc7ec7adf620e58a',
    'zerowall-science-9.3.4-linux-x64.AppImage': '2c0f4454573efe0c6c2acbdb3a2ef820bd7f8f7202431db4f5f21a954dff68cd',
  }
  const signing = {
    'zerowall-science-9.3.4-win-x64.cer': '005c3fd75aacfb6f7ce9961b7d9f1e1db784b12045af5566333d07b3ba85bee8',
    'zerowall-science-9.3.4-win-x64.signing.json': '6d9fa81a6577f7fe83acbe47838dc3ef00788638c20e0dbea4e5c5730ce68fb5',
  }
  const files = { ...installers, ...signing }
  const input = { version: '9.3.4', tag: 'v9.3.4', request, files }
  assert.deepEqual(reviewedInstallers(input), Object.keys(installers))
  for (const change of [{ version: '9.3.5' }, { tag: 'v9.3.4-rc.1' }]) {
    assert.throws(() => reviewedInstallers({ ...input, ...change }), /Unapproved/)
  }
  for (const field of Object.keys(request)) {
    assert.throws(() => reviewedInstallers({ ...input, request: { ...request, [field]: null } }), /Unapproved/)
  }
  for (const name of Object.keys(signing)) {
    assert.throws(() => reviewedInstallers({ ...input, files: { ...files, [name]: '0'.repeat(64) } }), /Windows signing/)
  }
  for (const name of Object.keys(installers)) {
    assert.throws(() => reviewedInstallers({ ...input, files: { ...files, [name]: '0'.repeat(64) } }), /SHA256SUMS/)
  }
})

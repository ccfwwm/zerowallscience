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
  const request = { desktop: '9.3.6', run: 53329855955, archiveRun: 53334046318,
    archiveDigest: 'sha256:436e02332d33554fe012c86fb0a7a7e20eb2bbe210c64957303f91433819de26' }
  const installers = {
    'zerowall-science-9.3.6-mac-arm64.dmg': 'e4eb682de2f0c4e9f39526cacdd63c7b5b893b316366f4b3f2d8dd66ee078bbb',
    'zerowall-science-9.3.6-mac-x64.dmg': '48f47779b5c1b07c3f378c869c64060415c4402bba4d3aae2d18ea83c19c51a5',
    'zerowall-science-9.3.6-win-x64.exe': 'd904577d68f6cc0eb3f80386f41730e024df6f5b544430707f711ac9792b7d27',
    'zerowall-science-9.3.6-linux-x64.AppImage': 'f8cb60647ec3053d3eef38d9da45d0b4fcda5310ef82b8ee341c4be0b98ba878',
  }
  const signing = {
    'zerowall-science-9.3.6-win-x64.cer': 'f00f00258fd0e5cfef74351ab0d2c7f3517c4adcdb73ece35ead2a68aa651caa',
    'zerowall-science-9.3.6-win-x64.signing.json': '4955b6d0c735e7e2233036e1df3a641d96246df147814f20b66b608755935be5',
  }
  const files = { ...installers, ...signing }
  const input = { version: '9.3.6', tag: 'v9.3.6', request, files }
  assert.deepEqual(reviewedInstallers(input), Object.keys(installers))
  for (const change of [{ version: '9.3.7' }, { tag: 'v9.3.6-rc.1' }]) {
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

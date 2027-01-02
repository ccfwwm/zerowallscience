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
  const request = { desktop: '9.3.5', run: 53281265815, archiveRun: 53288895417,
    archiveDigest: 'sha256:d09674cd36fecc7581b1fab525f96ea764917171e3fe7e2f7152740fb74579fc' }
  const installers = {
    'zerowall-science-9.3.5-mac-arm64.dmg': '029f138ccdcf8649dc29020e11099811023a4791900f300fae5002fdff03f4a1',
    'zerowall-science-9.3.5-mac-x64.dmg': '5378bcb775b026f350877bf9de938eaf6736ea5f39bba30f9d89de3597b98e7f',
    'zerowall-science-9.3.5-win-x64.exe': 'de4c155acbbb595d00c5369c5745e34e10c5961051039776ba4743b98cf8bdff',
    'zerowall-science-9.3.5-linux-x64.AppImage': '68197049e9b01277da39f17fe10b928861a35d24434feae45b49b1d483f57d71',
  }
  const signing = {
    'zerowall-science-9.3.5-win-x64.cer': '9ac8ed5b95edfe1367ab3a3f8c70149ea3fc836adb74b81b185ed0dbf6b5a2d7',
    'zerowall-science-9.3.5-win-x64.signing.json': '062ccc1846f3572b1994c8b3663e14d4d3f1d792829c3a02d425edd05aec41dc',
  }
  const files = { ...installers, ...signing }
  const input = { version: '9.3.5', tag: 'v9.3.5', request, files }
  assert.deepEqual(reviewedInstallers(input), Object.keys(installers))
  for (const change of [{ version: '9.3.6' }, { tag: 'v9.3.5-rc.1' }]) {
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

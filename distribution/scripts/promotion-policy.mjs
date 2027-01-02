import { createHash } from 'node:crypto'

/** The local Mac builds must match the Windows and Linux revision from run 63. */
const expedited = Object.freeze({
  runId: 52796323176,
  commit: 'f33999eb6eeba05e1c08abec5890ccb91e6d8569',
})
const desktopJobs = ['build (windows-2025, win-x64)', 'build (ubuntu-24.04, linux-x64)']
const candidateJobs = ['import-macos (mac-arm64)', 'import-macos (mac-x64)', 'plugins', 'publish']

/**
 * Resolve the build that supplies the four desktop packages.
 * @param {string} version - Desktop package version.
 * @param {string} tag - Candidate identifier.
 * @param {string} commit - Workflow checkout revision.
 * @returns {{commit: string, runId?: number}} Source revision and the earlier Windows and Linux build, if reused.
 */
export function candidateSource(version, tag, commit) {
  return version === '9.3.1' && tag === 'v9.3.1-rc.4' ? expedited : { commit }
}

/**
 * Determine which source revision and approval requirements apply before publishing.
 * @param {string} version - Desktop package version.
 * @param {string} tag - Candidate identifier.
 * @param {string} commit - Workflow checkout revision.
 * @param {object} release - Public candidate metadata from GitHub.
 * @param {number} now - Current timestamp in milliseconds.
 * @returns {{commit: string, runId?: number}} Expected artifact revision and required expedited run.
 */
export function promotionPolicy(version, tag, commit, release, now = Date.now()) {
  const age = now - Date.parse(release.publishedAt)
  if (release.isDraft !== false || release.isPrerelease !== true || !Number.isFinite(age) || age < 0) {
    throw new Error('A published candidate is required')
  }
  return candidateSource(version, tag, commit)
}

/**
 * Verify the completed Windows and Linux jobs separately from the local Mac import and candidate publication.
 * @param {object} run - Workflow run returned by the GitHub Actions API.
 * @param {object[]} jobs - All jobs for the run, including previous attempts.
 * @param {{runId: number, commit: string}} [candidate] - Signed candidate workflow identity for the second check.
 */
export function verifyExpeditedRun(run, jobs, candidate) {
  const expected = candidate ?? expedited
  if (!Number.isSafeInteger(expected.runId) || !/^[a-f0-9]{40}$/.test(expected.commit)
    || run.id !== expected.runId || run.repository?.full_name !== 'ccfwwm/zerowallscience'
    || run.path !== '.github/workflows/zerowall-release.yml' || run.head_branch !== 'main'
    || run.head_sha !== expected.commit || run.event !== 'workflow_dispatch'
    || (candidate ? run.conclusion !== 'success' : !['success', 'cancelled', 'failure'].includes(run.conclusion))) {
    throw new Error('Unverified 9.3.1 candidate workflow')
  }
  const requiredJobs = candidate ? candidateJobs : desktopJobs
  for (const name of requiredJobs) {
    const job = jobs.filter(item => item.name === name).sort((a, b) => b.run_attempt - a.run_attempt)[0]
    if (job?.conclusion !== 'success' || job.run_id !== run.id || job.head_sha !== run.head_sha) {
      throw new Error('Required candidate job did not pass: ' + name)
    }
  }
}

/**
 * Match the installers to SHA256SUMS and the Windows certificate and signing record to the reviewed build.
 * @param {object} input - Release identity, selected workflow records and actual file hashes.
 * @returns {string[]} Installer names in the same order as the staging receipt.
 */
export function reviewedInstallers({ version, tag, request, files }) {
  if (version !== '9.3.6' || tag !== 'v9.3.6' || request.desktop !== version
    || request.run !== 53329855955 || request.archiveRun !== 53334046318
    || request.archiveDigest !== 'sha256:436e02332d33554fe012c86fb0a7a7e20eb2bbe210c64957303f91433819de26') {
    throw new Error('Unapproved desktop build or plugin archive')
  }
  const names = ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe', 'linux-x64.AppImage']
    .map(name => 'zerowall-science-' + version + '-' + name)
  const sums = names.map(name => files[name] + '  ' + name + '\n').join('')
  if (createHash('sha256').update(sums).digest('hex') !== '7d71562f048a57f6d59d7f3486ed6d443812a6837888308960de648d49e40729') {
    throw new Error('Installer digests differ from the reviewed SHA256SUMS')
  }
  const windows = 'zerowall-science-' + version + '-win-x64'
  if (files[windows + '.cer'] !== 'f00f00258fd0e5cfef74351ab0d2c7f3517c4adcdb73ece35ead2a68aa651caa'
    || files[windows + '.signing.json'] !== '4955b6d0c735e7e2233036e1df3a641d96246df147814f20b66b608755935be5') {
    throw new Error('Windows signing files differ from the reviewed build')
  }
  return names
}

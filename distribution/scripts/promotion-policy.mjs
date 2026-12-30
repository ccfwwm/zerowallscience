/** Only the signed 9.3.1 candidate built by run 63 can use expedited promotion. */
const expedited = Object.freeze({
  runId: 52796323176,
  commit: 'f33999eb6eeba05e1c08abec5890ccb91e6d8569',
})
const requiredJobs = [
  'build (windows-2025, win-x64)', 'build (ubuntu-24.04, linux-x64)',
  'build-macos (mac-arm64)', 'build-macos (mac-x64)', 'plugins', 'publish',
]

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
  if (version === '9.3.1' && tag === 'v9.3.1-rc.4') return expedited
  if (age < 48 * 3600_000) throw new Error('Candidate must be live for 48 hours')
  return { commit }
}

/**
 * Require a successful candidate workflow and each platform, plugin and publication job.
 * @param {object} run - Workflow run returned by the GitHub Actions API.
 * @param {object[]} jobs - All jobs for the candidate, including previous attempts.
 */
export function verifyExpeditedRun(run, jobs) {
  if (run.id !== expedited.runId || run.repository?.full_name !== 'ccfwwm/zerowallscience'
    || run.path !== '.github/workflows/zerowall-release.yml' || run.head_branch !== 'main'
    || run.head_sha !== expedited.commit || run.event !== 'workflow_dispatch' || run.conclusion !== 'success') {
    throw new Error('Unverified 9.3.1 candidate workflow')
  }
  for (const name of requiredJobs) {
    const job = jobs.filter(item => item.name === name).sort((a, b) => b.run_attempt - a.run_attempt)[0]
    if (job?.conclusion !== 'success' || job.run_id !== run.id || job.head_sha !== run.head_sha) {
      throw new Error('Required candidate job did not pass: ' + name)
    }
  }
}

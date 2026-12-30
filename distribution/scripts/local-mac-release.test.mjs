import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import { validateLocalMac } from './local-mac-release.mjs'

test('the release workflow builds Windows and Linux and only imports finished Mac files on candidate requests', async () => {
  const { jobs } = load(await readFile('.github/workflows/zerowall-release.yml', 'utf8'))
  assert.deepEqual(jobs.build.strategy.matrix.include.map(item => item.target), ['win-x64', 'linux-x64'])
  assert.equal(jobs['build-macos'], undefined)
  const transfer = jobs['import-macos']
  assert.deepEqual(transfer.strategy.matrix.target, ['mac-arm64', 'mac-x64'])
  assert.match(transfer.if, /inputs.operation == 'candidate'/)
  const steps = transfer.steps.map(step => step.run).filter(Boolean).join('\n')
  assert.match(steps, /local-mac-release.mjs verify/)
  assert.doesNotMatch(steps, /package:desktop|pnpm|notarytool|DSH_PACKAGING_CONFIG_DIR/)
  assert.ok(jobs.plugins.needs.includes('import-macos'))
  assert.ok(jobs.publish.needs.includes('import-macos'))
})

for (const target of ['mac-arm64', 'mac-x64']) {
  test(target + ' requires a matching tested build, notarized artifacts and complete local file digests', () => {
    const expected = { target, commit: 'b'.repeat(40), version: '9.3.1' }
    const info = { ...expected, teamId: 'RW4KSAZTM7', notarized: true, preview: false, dirty: false }
    const names = ['science/' + target + '.json', 'science/stable-' + target + '.yml',
      ...['dmg', 'zip', 'zip.blockmap'].map(ext => 'science/zerowall-science-9.3.1-' + target + '.' + ext),
      'python/runtime.json', 'python/uv', 'python/core.lock']
    const files = Object.fromEntries(names.map(name => [name, 'a'.repeat(64)]))
    const receipt = { ...expected, tests: 'passed', files }
    validateLocalMac(expected, info, receipt, files)
    for (const patch of [{ commit: 'e'.repeat(40) }, { target: 'linux-x64' }, { dirty: true }, { notarized: false }, { teamId: 'wrong' }]) {
      assert.throws(() => validateLocalMac(expected, { ...info, ...patch }, receipt, files), /matching/)
    }
    assert.throws(() => validateLocalMac(expected, info, { ...receipt, tests: 'failed' }, files), /matching/)
    for (const name of names) {
      const partial = { ...files }
      delete partial[name]
      assert.throws(() => validateLocalMac(expected, info, { ...receipt, files: partial }, partial), /digest/)
      assert.throws(() => validateLocalMac(expected, info, receipt, { ...files, [name]: 'b'.repeat(64) }), /digest/)
    }
    const extra = { ...files, 'science/unexpected': 'c'.repeat(64) }
    assert.throws(() => validateLocalMac(expected, info, { ...receipt, files: extra }, extra), /digest/)
  })
}

test('direct Qiniu publication only reads the approved build and has no registry or GitHub release permission', async () => {
  const { jobs } = load(await readFile('.github/workflows/zerowall-release.yml', 'utf8'))
  const job = jobs.qiniu
  assert.match(job.if, /inputs.operation == 'qiniu-9\.3\.1'/)
  assert.match(job.if, /inputs.candidate == 'v9\.3\.1-rc\.4'/)
  assert.match(job.if, /github.ref == 'refs\/heads\/main'/)
  assert.equal(job.environment, 'zerowall-production')
  assert.deepEqual(job.permissions, { actions: 'read', contents: 'read' })
  assert.equal(job.env.BUILD_COMMIT, 'f33999eb6eeba05e1c08abec5890ccb91e6d8569')
  assert.deepEqual(job.steps.filter(step => step.with?.['run-id']).map(step => [step.with.name, step.with['run-id']]),
    [['science-win-x64', 52796323176], ['science-linux-x64', 52796323176]])
  assert.doesNotMatch(JSON.stringify(job), /NPM_TOKEN|upload-artifact|package:desktop|zerowall:pack/)
  assert.match(JSON.stringify(job), /local-mac-release.mjs verify/)
})

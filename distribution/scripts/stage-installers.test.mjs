import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { stageInstallers } from './stage-installers.mjs'

test('only a complete matching build can write immutable installers and checksums', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'candidate-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const writes = []
  const checks = []
  const store = { base: 'https://zerowall.chengxunkeji.cn',
    upload(asset, mutable) { assert.equal(mutable, false); writes.push(asset.key) },
    verify(asset) { checks.push(asset.key) } }
  const plugins = { '@zerowall/test': '1.0.0' }
  const build = { version: '9.3.2', commit: 'a'.repeat(40), dsh: '1' }
  const run = () => stageInstallers({ ...build, directory, host: { dependencies: plugins }, store })
  const record = (target, extra) => writeFile(join(directory, target + '.json'), JSON.stringify({
    ...build, target, plugins, preview: false, hostProtocol: 2, abi: '137', dirty: false, teamId: 'RW4KSAZTM7', notarized: true, ...extra,
  }))
  const files = ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe', 'linux-x64.AppImage'].map(name => 'zerowall-science-9.3.2-' + name)
  for (const name of files) await writeFile(join(directory, name), name)
  for (const target of ['mac-arm64', 'mac-x64', 'win-x64', 'linux-x64']) await record(target)
  for (const [target, patch] of [['linux-x64', { commit: 'b'.repeat(40) }], ['mac-x64', { notarized: false }], ['win-x64', { plugins: {} }]]) {
    await record(target, patch)
    await assert.rejects(run())
    assert.deepEqual(writes, [])
    await record(target)
  }
  await run()
  assert.deepEqual(writes, [...files, 'SHA256SUMS'].map(name => 'candidates/9.3.2/' + build.commit + '/' + name))
  assert.deepEqual(checks, writes)
})

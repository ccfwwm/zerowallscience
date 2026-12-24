import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { verifyMacFeed, verifyPluginInventory } from './desktop-inventory.mjs'

test('desktop host pins define a complete and unique archive set', async () => {
  const host = JSON.parse(await readFile(new URL('../../apps/desktop-host/package.json', import.meta.url), 'utf8'))
  const packages = Object.entries({ ...host.dependencies, ...host.optionalDependencies })
    .filter(([name]) => name.startsWith('@zerowall/')).map(([name, version]) => ({ name, version }))
  verifyPluginInventory(packages, host)
  assert.throws(() => verifyPluginInventory(packages.slice(1), host))
  assert.throws(() => verifyPluginInventory([packages[1], ...packages.slice(1)], host))
  assert.throws(() => verifyPluginInventory([{ ...packages[0], version: '0.0.0' }, ...packages.slice(1)], host))
})

for (const target of ['mac-arm64', 'mac-x64']) {
  test(target + ' must use the signed ZIP and its own immutable release directory', () => {
    const info = { version: '9.2.8', target, preview: false, dirty: false, teamId: 'RW4KSAZTM7', notarized: true }
    const prefix = 'newui/releases/9.2.8/' + target
    const url = 'https://zerowall.chengxunkeji.cn/' + prefix + '/zerowall-science-9.2.8-' + target + '.zip'
    const feed = { version: info.version, files: [{ url, size: 120, sha512: 'digest' }], path: url, sha512: 'digest' }
    const verify = (patch = {}, yaml = feed) => verifyMacFeed({ ...info, ...patch }, JSON.stringify(yaml), 120, 'digest')
    assert.deepEqual(verify(), { prefix, pointer: 'newui/stable/' + target + '/stable-mac.yml' })
    for (const invalid of [{ dirty: true }, { preview: true }, { teamId: 'OTHER' }, { notarized: false }]) {
      assert.throws(() => verify(invalid))
    }
    for (const corrupt of [{ size: 0 }, { url: 'https://example.org/a.zip' }, { sha512: 'other' }]) {
      assert.throws(() => verify({}, { ...feed, files: [{ ...feed.files[0], ...corrupt }] }))
    }
    assert.throws(() => verify({}, { ...feed, path: 'https://example.org/a.zip' }))
  })
}

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import { stagePlatformFeeds, verifyMacFeed, verifyPluginInventory } from './desktop-inventory.mjs'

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

function platformFixture() {
  const inventory = new Map()
  const files = {}
  const generated = new Map()
  const writes = new Map()
  const digest = 'a'.repeat(64)
  const commit = 'b'.repeat(40)
  for (const [target, suffixes] of Object.entries({
    'win-x64': ['exe', 'exe.blockmap', 'exe.plugins.json'],
    'linux-x64': ['AppImage'],
    'mac-arm64': ['zip', 'zip.blockmap', 'dmg'],
    'mac-x64': ['zip', 'zip.blockmap', 'dmg'],
  })) {
    inventory.set(target, { target, version: '9.3.1', commit, teamId: 'RW4KSAZTM7', notarized: true })
    for (const suffix of suffixes) files['zerowall-science-9.3.1-' + target + '.' + suffix] = digest
    if (target.startsWith('mac-')) files['stable-' + target + '.yml'] = digest
  }
  const options = {
    inventory, files, version: '9.3.1', commit, releaseDate: '2026-12-30T10:11:12.000Z', releaseNotes: 'Release notes',
    size: async name => name.length, sha512: async name => 'hash-' + name,
    write: async (name, data) => { generated.set(name, data) },
    upload: async (name, key) => {
      assert.ok(!writes.has(key) && (generated.has(name) || files[name]))
      writes.set(key, name)
    },
  }
  return { options, generated, writes }
}

test('stages all four version directories before returning newui pointers, with architecture-specific Mac feeds', async () => {
  const { options, generated, writes } = platformFixture()
  const pointers = await stagePlatformFeeds(options)
  assert.deepEqual(pointers, [
    ['stable.yml', 'newui/stable/win-x64/stable.yml'],
    ['stable-linux.yml', 'newui/stable/linux-x64/stable-linux.yml'],
    ['stable-mac-arm64.yml', 'newui/stable/mac-arm64/stable-mac.yml'],
    ['stable-mac-x64.yml', 'newui/stable/mac-x64/stable-mac.yml'],
  ])
  assert.equal(writes.size, 18)
  for (const [name, pointer] of pointers) {
    const target = pointer.split('/')[2]
    const prefix = 'newui/releases/9.3.1/' + target + '/'
    assert.equal(writes.get(prefix + name), name)
    assert.equal(writes.has(pointer), false)
    const record = JSON.parse(generated.get(writes.get(prefix + 'release.json')))
    assert.equal(record.commit, options.commit)
    assert.equal(record.target, target)
    for (const entry of record.files) {
      const file = writes.get(entry.key)
      assert.ok(entry.key.startsWith(prefix))
      assert.equal(entry.bytes, file.length)
      assert.equal(entry.sha256, options.files[file])
    }
    if (target.startsWith('mac-')) {
      assert.equal(record.notarized, true)
      assert.equal(record.files.length, 4)
      assert.equal(generated.has(name), false)
    } else {
      const feed = load(generated.get(name))
      const binary = writes.get(record.files[0].key)
      assert.equal(feed.path, 'https://zerowall.chengxunkeji.cn/' + prefix + binary)
      assert.equal(feed.sha512, 'hash-' + binary)
      assert.deepEqual(feed.files, [{ url: feed.path, size: binary.length, sha512: feed.sha512 }])
      assert.equal(record.files.length, target === 'win-x64' ? 3 : 1)
    }
  }
})

test('rejects a missing digest or cross-build metadata before uploading any platform', async () => {
  for (const change of [
    o => { delete o.files['zerowall-science-9.3.1-win-x64.exe.plugins.json'] },
    o => { o.inventory.get('mac-x64').notarized = false },
    o => { o.inventory.get('linux-x64').commit = 'wrong' },
    o => { o.inventory.delete('mac-arm64') },
    o => { o.inventory.get('win-x64').version = '9.3.0' },
  ]) {
    const { options, writes } = platformFixture()
    change(options)
    await assert.rejects(stagePlatformFeeds(options), /Missing signed|Mismatched desktop|Unsigned Mac/)
    assert.equal(writes.size, 0)
  }
})

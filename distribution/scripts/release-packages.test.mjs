import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { catalogIcons, pendingRegistryTags, pluginReleaseTrack } from './release-packages.mjs'

test('the release publishes the catalog and icons under the installed Desktop market URL', async () => {
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url)))
  const track = pluginReleaseTrack(version)
  const profile = await readFile(new URL('../../apps/desktop-host/src/profile.ts', import.meta.url), 'utf8')
  assert.ok(profile.includes('https://zerowall.chengxunkeji.cn/' + track.prefix + 'plugins.json'))
  assert.equal(track.index, 'market/' + track.tag + '/index.json')
  assert.notEqual(track.prefix, pluginReleaseTrack('0.3.9').prefix)
  assert.throws(() => pluginReleaseTrack('../latest'), /Invalid Harness version/)
})

test('the catalog uploads each verified relative icon once and refuses invalid paths or changed bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-icons-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const icon = 'icons/ba7816bf8f01cfea.png'
  await mkdir(join(root, 'market/icons'), { recursive: true })
  const path = join(root, 'market', icon)
  await writeFile(path, 'abc')
  assert.deepEqual(await catalogIcons(root, [{}, { icon }, { icon }]), new Map([[icon, Buffer.from('abc')]]))
  await assert.rejects(catalogIcons(root, [{ icon: '../' + icon }]), /Invalid catalog icon path/)
  await writeFile(path, 'edited')
  await assert.rejects(catalogIcons(root, [{ icon }]), /digest mismatch/)
})

test('retries fill missing registry tags without replacing newer releases', () => {
  const tag = 'dsh-0.4'
  assert.deepEqual(pendingRegistryTags(tag, '0.3.0', { [tag]: '0.3.0', latest: '0.2.2' }), ['latest'])
  assert.deepEqual(pendingRegistryTags(tag, '0.3.0', { [tag]: '0.3.0', latest: '0.3.0' }), [])
  assert.throws(() => pendingRegistryTags(tag, '0.3.0', { latest: '0.4.0' }), /newer version/)
})

import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { catalogIcons, pendingRegistryTags, pluginReleaseTrack, verifyPublishedPlugins } from './release-packages.mjs'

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

test('promotion checks all public pins, including services, without publishing during Desktop-only promotion', async () => {
  const mcp = '@zerowall/dsh-plugin-mcp'
  const service = '@zerowall/research-store'
  const version = '0.3.0'
  const catalog = 'https://example.org/stable/catalog/dsh-0.4/plugins.json'
  const host = {
    dependencies: { [mcp]: version, 'dsh-free-search': '1.7.9' },
    optionalDependencies: { [service]: version },
    dsh: { installation: { profileOverrides: [mcp, 'dsh-free-search'] } },
  }
  const packages = [mcp, service].map(name => ({ name, integrity: 'sha512-' + name }))
  const registry = name => 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/' + version
  const entry = { name: mcp, versions: [{ version, source: { type: 'npm' } }] }
  const data = new Map(packages.map(({ name, integrity }) => [registry(name), { name, version, dist: { integrity } }]))
  data.set(catalog, { format: 1, plugins: [entry] })
  const calls = []
  const request = async (url, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, undefined)
    calls.push(url)
    return data.has(url) ? Response.json(data.get(url)) : new Response(null, { status: 404 })
  }
  const check = (archives = packages) => verifyPublishedPlugins(catalog, host, archives, request)
  await check([])
  assert.deepEqual(calls.sort(), [...data.keys()].sort())
  await check()
  await assert.rejects(check([{ name: mcp, integrity: 'different' }, packages[1]]), /integrity mismatch/)
  data.set(catalog, { format: 1, plugins: [{ name: mcp, versions: [{ version: '0.2.1', source: { type: 'npm' } }] }] })
  await assert.rejects(check(), /offering @zerowall\/dsh-plugin-mcp@0.3.0/)
  data.set(catalog, { format: 1, plugins: [entry, entry] })
  await assert.rejects(check(), /one catalog entry/)
  data.delete(catalog)
  data.delete(registry(mcp))
  data.delete(registry(service))
  await assert.rejects(check([]), /feeds unchanged.*plugins.json .*404.*mcp@0.3.0 .*404.*research-store@0.3.0 .*404/)
})

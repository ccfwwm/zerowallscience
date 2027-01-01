/** Exercise the Desktop release check with local manifests and simulated public npm replies. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyUpstreamPlugins } from './verify-upstream-plugins.mjs'

const plugins = ['dsh-free-search', 'dsh-better-sidebar', 'dsh-ssh-ops', '@michengai/dsh-archive-manager']
const hostPath = 'apps/desktop-host'
const runtime = '0.4.1-alpha.1'
const version = '1.2.3'

async function fixture(t, names = [plugins[0]]) {
  const root = await mkdtemp(join(tmpdir(), 'upstream-plugins-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const save = async (path, value) => {
    await mkdir(join(root, path), { recursive: true })
    await writeFile(join(root, path, 'package.json'), JSON.stringify(value))
  }
  const host = {
    version: runtime,
    dependencies: Object.fromEntries(names.map(name => [name, version])),
    dsh: { installation: { profileOverrides: ['@zerowall/owned', ...names] } },
  }
  const science = { peerDependencies: Object.fromEntries(names.map(name => [name, '>=' + version])) }
  const lock = {
    importers: { [hostPath]: { dependencies: {} } },
    packages: {},
  }
  const installed = name => hostPath + '/node_modules/' + name
  const record = name => ({ name, version, engines: { dsh: '>=0.4.0-rc.1 <0.5.0-0' }, dist: { integrity: 'sha512-fixture' } })
  for (const name of names) {
    await save(installed(name), record(name))
    lock.importers[hostPath].dependencies[name] = { specifier: version, version: version + '(patch_hash=fixture)(peer@1)' }
    lock.packages[name + '@' + version] = { resolution: record(name).dist }
  }
  const saveLock = () => writeFile(join(root, 'pnpm-lock.yaml'), JSON.stringify(lock))
  await save('.', { version: runtime })
  await save(hostPath, host)
  await save('distribution/science', science)
  await saveLock()
  const calls = []
  const check = (reply = row => Response.json(row)) => verifyUpstreamPlugins(root, async (url, options) => {
    calls.push({ url, options })
    const name = decodeURIComponent(new URL(url).pathname.split('/')[1])
    return reply(record(name), calls.length)
  })
  return { root, calls, check, save, saveLock, host, science, lock, installed, record }
}

test('checks every upstream override anonymously without installing packages or changing manifests', async t => {
  const { root, check, calls, host, installed } = await fixture(t, plugins)
  assert.deepEqual(await check(), plugins.map(name => name + '@' + version))
  assert.deepEqual(calls.map(call => call.url).sort(), plugins.map(name => 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest').sort())
  for (const { options } of calls) {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(options.headers, undefined)
  }
  assert.equal(await readFile(join(root, hostPath, 'package.json'), 'utf8'), JSON.stringify(host))
  await assert.rejects(readFile(join(root, installed('@zerowall/owned'), 'package.json')), { code: 'ENOENT' })
})

test('rejects missing, duplicate or non-package override names before accessing npm', async t => {
  const { host, check, calls, save } = await fixture(t, plugins)
  for (const overrides of [plugins.slice(1), [...plugins, plugins[0]], ['../../other']]) {
    host.dsh.installation.profileOverrides = overrides
    await save(hostPath, host)
    await assert.rejects(check(), /profileOverrides/)
  }
  assert.equal(calls.length, 0)
})

test('rejects a floating dependency, an unreviewed Science floor and a stale lockfile', async t => {
  const { check, calls, host, save, science, lock, saveLock } = await fixture(t)
  const [name] = plugins
  host.dependencies[name] = '^' + version
  await save(hostPath, host)
  await assert.rejects(check(), /exact version/)
  host.dependencies[name] = version
  await save(hostPath, host)
  science.peerDependencies[name] = '>=1.2.2'
  await save('distribution/science', science)
  await assert.rejects(check(), /Unreviewed pin/)
  science.peerDependencies[name] = '>=' + version
  await save('distribution/science', science)
  lock.importers[hostPath].dependencies[name].version = '1.2.2'
  await saveLock()
  await assert.rejects(check(), /lock entry/)
  assert.equal(calls.length, 0)
})

test('reads the Desktop Host dependency itself and rejects both older and newer installations', async t => {
  const { root, check, calls, installed, save, record } = await fixture(t)
  const [name] = plugins
  await save('node_modules/' + name, record(name))
  for (const change of [{ version: '1.2.2' }, { version: '1.2.4' }, { name: 'other' }]) {
    await save(installed(name), { ...record(name), ...change })
    await assert.rejects(check(), /Installed .*expected dsh-free-search@1\.2\.3/)
  }
  await rm(join(root, installed(name)), { recursive: true })
  await assert.rejects(check(), /Cannot read apps\/desktop-host\/node_modules/)
  assert.equal(calls.length, 0)
})

test('blocks outdated pins, moved tags, other npm identities and different archive bytes', async t => {
  const { check } = await fixture(t)
  for (const [change, message] of [
    [{ version: '1.2.4' }, /outdated pin .*npm latest 1\.2\.4/],
    [{ version: '1.2.2' }, /unreviewed upgrade/],
    [{ name: 'other' }, /unexpected identity/],
    [{ version: 'latest' }, /unexpected identity/],
    [{ dist: { integrity: 'sha512-other' } }, /integrity differs/],
  ]) await assert.rejects(check(row => Response.json({ ...row, ...change })), message)
})

test('uses the startup DSH compatibility rules for both local and published manifests', async t => {
  const { check, save, installed, record, host } = await fixture(t)
  const [name] = plugins
  const peerDependencies = { '@deepseek-ai/dsh-tools': '>=0.5.0' }
  await save(installed(name), { ...record(name), engines: { dsh: '>=0.5.0' } })
  await assert.rejects(check(), /Installed plugin is incompatible with DSH 0\.4\.1-alpha\.1/)
  await save(installed(name), { ...record(name), peerDependencies })
  await assert.rejects(check(row => Response.json({ ...row, engines: {}, peerDependencies })), /Public npm plugin is incompatible.*dsh-tools/)
  assert.deepEqual(await check(), [name + '@' + version])
  await save(hostPath, { ...host, version: '0.5.0' })
  await assert.rejects(check(), /workspace DSH version/)
})

test('retries only temporary HTTP failures, caps attempts and suppresses private transport diagnostics', async t => {
  const { calls, check } = await fixture(t)
  await check((row, attempt) => attempt === 1 ? new Response(null, { status: 503 }) : Response.json(row))
  assert.equal(calls.length, 2)
  await assert.rejects(check(() => new Response('private details', { status: 404 })), /HTTP 404/)
  assert.equal(calls.length, 3)
  await assert.rejects(check(() => { throw new DOMException('private details', 'TimeoutError') }), error => {
    assert.match(error.message, /timeout.*retry/)
    assert.doesNotMatch(error.message, /private details/)
    return true
  })
  assert.equal(calls.length, 5)
  await assert.rejects(check(() => new Response('not JSON')), /invalid JSON/)
  assert.equal(calls.length, 7)
})

test('reports all failing plugins together and preserves the frozen install', async t => {
  const { calls, check, root, installed } = await fixture(t, plugins)
  await assert.rejects(check(row => Response.json({ ...row, version: '1.2.4' })), error => {
    for (const name of plugins) assert.ok(error.message.includes(name))
    return true
  })
  assert.equal(calls.length, plugins.length)
  for (const name of plugins) assert.equal(JSON.parse(await readFile(join(root, installed(name), 'package.json'))).version, version)
})

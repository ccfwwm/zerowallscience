import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { load } from 'js-yaml'
import { fetchReleaseMetadata, publicationOrder, publishCatalog, publishRegistry, verifyPluginRepository, verifyRegistry } from './publish-plugins.mjs'
import { pluginReleaseTrack } from './release-packages.mjs'

const tag = 'dsh-0.4'
const version = '0.3.0'
const service = { name: '@zerowall/service', version, integrity: 'one', archive: 'service.tgz' }
const plugin = { name: '@zerowall/plugin', version, integrity: 'two', archive: 'plugin.tgz', dependencies: { [service.name]: version } }
const science = { name: '@zerowall/dsh-bundle-science', version, peerDependencies: { [plugin.name]: '>=0.3.0' } }

const metadataUrl = 'https://registry.npmjs.org/%40zerowall%2Fservice'
const reset = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })

test('metadata reads recover from a reset and a temporary gateway error without changing the request', async () => {
  const options = { redirect: 'error', signal: AbortSignal.timeout(30_000) }
  const waits = []
  let calls = 0
  const response = await fetchReleaseMetadata(metadataUrl, options, {
    request: async (url, init) => {
      assert.equal(url, metadataUrl)
      assert.equal(init, options)
      calls++
      if (calls === 1) throw reset
      if (calls === 2) return new Response('busy', { status: 503 })
      return Response.json({ version })
    },
    wait: async ms => { waits.push(ms) },
  })
  assert.deepEqual(waits, [500, 1000])
  assert.deepEqual(await response.json(), { version })
})

test('permanent errors, aborts and writes never trigger a second request', async () => {
  const wait = assert.fail
  const request = async () => new Response(null, { status: 403 })
  assert.equal((await fetchReleaseMetadata(metadataUrl, {}, { request, wait })).status, 403)
  const invalid = new TypeError('TLS', { cause: { code: 'CERT_HAS_EXPIRED' } })
  await assert.rejects(fetchReleaseMetadata(metadataUrl, {}, { request: async () => { throw invalid }, wait }), invalid)
  const unused = { request: assert.fail, wait }
  await assert.rejects(fetchReleaseMetadata(metadataUrl, { method: 'POST' }, unused), /GET/)
  await assert.rejects(fetchReleaseMetadata(metadataUrl, { body: 'bytes' }, unused), /GET/)
  await assert.rejects(fetchReleaseMetadata(metadataUrl, { signal: AbortSignal.abort() }, unused), { name: 'AbortError' })
})

test('persistent transport errors stop after five attempts and leave the registry unverified', async () => {
  let calls = 0
  const request = async () => { calls++; throw reset }
  await assert.rejects(fetchReleaseMetadata(metadataUrl, {}, { request, wait: async () => {} }), /registry.npmjs.org.*ECONNRESET/)
  assert.equal(calls, 5)
})

test('all plugin manifests identify the signing GitHub repository and their own source directory', async () => {
  const host = JSON.parse(await readFile('apps/desktop-host/package.json', 'utf8'))
  const names = Object.keys({ ...host.dependencies, ...host.optionalDependencies }).filter(name => name.startsWith('@zerowall/'))
  assert.ok(names.length > 0)
  for (const name of names) {
    const path = name === science.name ? 'distribution/science' : 'distribution/plugins/' + name.split('/')[1]
    const manifest = JSON.parse(await readFile(path + '/package.json', 'utf8'))
    assert.equal(manifest.name, name)
    verifyPluginRepository(manifest)
    assert.throws(() => verifyPluginRepository({ name }), /Wrong GitHub source/)
    for (const change of [{ url: 'https://github.com/example/other.git' }, { directory: 'distribution/other' }]) {
      assert.throws(() => verifyPluginRepository({ name, repository: { ...manifest.repository, ...change } }), /Wrong GitHub source/)
    }
  }
})

test('runtime services precede plugins and peer consumers, even when input is reversed', () => {
  assert.deepEqual(publicationOrder([science, plugin, service]), [service, plugin, science])
  assert.throws(() => publicationOrder([science]), /Missing dependency/)
  assert.throws(() => publicationOrder([service, { ...plugin, dependencies: { [service.name]: '0.2.1' } }]), /Missing dependency/)
  assert.throws(() => publicationOrder([plugin, { ...service, dependencies: { [plugin.name]: version } }]), /Circular/)
})

function registry() {
  const data = new Map([service, plugin].map(item => [item.name, { versions: {}, 'dist-tags': { latest: '0.2.0' } }]))
  const writes = []
  const lookup = async name => data.get(name)
  function run([command, id, action, value, , series]) {
    writes.push([command, id, action])
    if (command === 'publish') {
      const item = [service, plugin].find(row => row.archive === id)
      const state = data.get(item.name)
      state.versions[version] = { name: item.name, version, dist: { integrity: item.integrity } }
      state['dist-tags'][series] = version
    } else {
      assert.equal(command, 'dist-tag')
      data.get(action.slice(0, action.lastIndexOf('@')))['dist-tags'][value] = version
    }
  }
  return { lookup, run, writes, wait: async () => {} }
}

test('a read-only registry check reports missing packages, stale tags and changed digests', async () => {
  const client = registry()
  await assert.rejects(verifyRegistry([service, plugin], tag, client.lookup), /plugin@0.3.0.*service@0.3.0/)
  assert.deepEqual(client.writes, [])
  await publishRegistry([service, plugin], tag, client)
  await verifyRegistry([service, plugin], tag, client.lookup)
  await assert.rejects(verifyRegistry([{ ...service, integrity: 'different' }], tag, client.lookup), /service@0.3.0/)
  delete (await client.lookup(plugin.name))['dist-tags'][tag]
  await assert.rejects(verifyRegistry([plugin], tag, client.lookup), /plugin@0.3.0/)
})

test('a collision or newer release on the last package prevents every write', async () => {
  for (const conflict of ['version', 'tag']) {
    const client = registry()
    const last = await client.lookup(plugin.name)
    if (conflict === 'version') last.versions[version] = { ...plugin, dist: { integrity: 'different' } }
    else last['dist-tags'].latest = '0.4.0'
    await assert.rejects(publishRegistry([service, plugin], tag, client), /collision|newer version/)
    assert.deepEqual(client.writes, [])
  }
})

test('a partial release resumes without republishing or advancing latest before all packages exist', async () => {
  const client = registry()
  const run = args => {
    if (args[1] === plugin.archive) throw new Error('Interrupted')
    client.run(args)
  }
  await assert.rejects(publishRegistry([service, plugin], tag, { ...client, run }), /Interrupted/)
  assert.equal((await client.lookup(service.name))['dist-tags'].latest, '0.2.0')
  await publishRegistry([service, plugin], tag, client)
  await publishRegistry([service, plugin], tag, client)
  assert.deepEqual(client.writes.map(row => row[0]), ['publish', 'publish', 'dist-tag', 'dist-tag'])
  for (const item of [service, plugin]) assert.deepEqual((await client.lookup(item.name))['dist-tags'], { latest: version, [tag]: version })
})

test('npm scans can exceed fifteen minutes without duplicate uploads or early latest tags', async () => {
  const client = registry()
  let elapsed = 0
  const wait = async ms => { elapsed += ms }
  const lookup = async name => {
    const current = await client.lookup(name)
    return name === service.name && elapsed < 16 * 60_000 ? { ...current, versions: {} } : current
  }
  const run = args => {
    if (args[0] === 'dist-tag') assert.ok(elapsed >= 16 * 60_000)
    else assert.equal(elapsed, 0)
    client.run(args)
  }
  await publishRegistry([service, plugin], tag, { lookup, run, wait })
  assert.deepEqual(client.writes.map(row => row[0]), ['publish', 'publish', 'dist-tag', 'dist-tag'])
})

test('unconfirmed publishes are never repeated or tagged within one run', async () => {
  const client = registry()
  await assert.rejects(publishRegistry([service], tag, { ...client, run: args => client.writes.push(args) }), /not confirmed/)
  assert.equal(client.writes.length, 1)
})

test('the plugin job can only update its own catalog and waits for all icon checks', async () => {
  const track = pluginReleaseTrack('0.4.1-alpha.1')
  const writes = []
  const store = {
    base: 'https://zerowall.chengxunkeji.cn',
    upload: ({ key }, mutable) => writes.push({ key, mutable }),
    refresh: keys => assert.deepEqual(keys, [track.prefix + 'plugins.json']),
    verify: () => {},
  }
  await assert.rejects(publishCatalog(track, { ...store, verify: () => { throw new Error('Bad icon') } }), /Bad icon/)
  assert.ok(writes.every(item => !item.mutable))
  await publishCatalog(track, store)
  assert.deepEqual(writes.pop(), { key: track.prefix + 'plugins.json', mutable: true })
  assert.ok(writes.every(item => item.key.startsWith(track.prefix + 'icons/') && !item.mutable))
})

test('only explicit main requests allow the protected job to publish, reinstall and then upload the catalog', async () => {
  const workflow = load(await readFile('.github/workflows/zerowall-release.yml', 'utf8'))
  assert.equal(workflow.on.workflow_dispatch.inputs.operation.default, 'build')
  const { jobs } = workflow
  const selection = jobs.inputs.steps.find(step => step.id === 'select').run
  assert.match(selection, /request=distribution\/npm-release.json/)
  assert.match(selection, /"\$requested_run" != "\$prior_run"/)
  assert.match(selection, /\.id == \$id/)
  assert.match(selection, /\.head_sha \| select/)
  assert.match(selection, /git merge-base --is-ancestor/)
  const job = jobs['publish-plugins']
  assert.equal(job.environment, 'zerowall-production')
  assert.equal(job.permissions.contents, 'read')
  assert.match(job.if, /github.ref == 'refs\/heads\/main'/)
  assert.match(job.if, /needs.inputs.outputs.plugins == 'true'/)
  assert.match(job.if, /needs.plugins.result == 'success'/)
  assert.match(job.if, /needs.inputs.outputs.archives != ''/)
  assert.match(selection, /\.head_branch == "main"/)
  assert.match(selection, /\.name == "plugins" and .conclusion == "success"/)
  assert.match(selection, /\.digest == \$digest/)
  assert.match(selection, /git diff --name-only "\$packed_at" HEAD/)
  assert.equal(job.steps.find(step => step.with?.name === 'science-plugins').with['run-id'], '${{ needs.inputs.outputs.archives || github.run_id }}')
  const [npm, install, catalog] = job.steps.slice(-3)
  assert.match(npm.run, /publish-plugins.mjs npm/)
  assert.match(install.run, /zerowall:isolated --registry/)
  assert.match(catalog.run, /publish-plugins.mjs catalog/)
  assert.doesNotMatch(JSON.stringify(npm), /QINIU/)
  assert.doesNotMatch(JSON.stringify([install, catalog]), /NPM_TOKEN/)
  assert.doesNotMatch(JSON.stringify(job), /publish-desktop|UPDATE_PRIVATE_KEY|gh release/)
})

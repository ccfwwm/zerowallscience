import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'

const env = {
  QINIU_DOMAIN: 'example.invalid', QINIU_REGION: 'z0', QINIU_BUCKET: 'test',
  QINIU_ACCESS_KEY: 'fixture', QINIU_SECRET_KEY: 'fixture',
}
const asset = { key: 'stable/latest.yml', path: import.meta.filename, cacheControl: 'public,max-age=60,must-revalidate' }

test('transient stat failures retry without treating an unknown immutable key as missing', async t => {
  const sdk = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('qiniu')
  const store = await openQiniuStore(env)
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  const codes = [-1, undefined, 503, 200, 429, 408, 612, 403]
  const stat = t.mock.method(sdk.rs.BucketManager.prototype, 'stat', (_bucket, _key, done) => {
    const code = codes.shift()
    done(null, {}, code === undefined ? undefined : { statusCode: code })
  })
  assert.equal(await store.exists(asset.key), true)
  assert.equal(await store.exists(asset.key), false)
  await assert.rejects(store.exists(asset.key), /HTTP 403/)
  assert.equal(stat.mock.callCount(), 8)
  await assert.rejects(store.upload(asset), /Qiniu stat failed/)
  assert.equal(stat.mock.callCount(), 13)
})

test('cache policy accepts CDN formatting but rejects changes to the expiration or revalidation', async t => {
  const store = await openQiniuStore(env)
  const bytes = await readFile(asset.path)
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  let header = 'public, max-age=60, must-revalidate'
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, { headers: { 'Cache-Control': header } }))
  assert.equal((await store.verify(asset)).bytes, bytes.length)
  for (header of ['public,max-age=3600,must-revalidate', 'public,max-age=60', 'private,max-age=60,must-revalidate']) {
    await assert.rejects(store.verify(asset), /cache policy/)
  }
})

test('server copy only uses a verified path and cannot overwrite an immutable object', async t => {
  const sdk = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('qiniu')
  const source = 'candidates/example/asset'
  const store = await openQiniuStore(env, new Map([[asset.path, source]]))
  const target = { path: asset.path, key: 'stable/releases/example/asset' }
  const manager = sdk.rs.BucketManager.prototype
  let exists = false
  t.mock.method(manager, 'stat', (_bucket, _key, done) => done(null, {}, { statusCode: exists ? 200 : 612 }))
  const copy = t.mock.method(manager, 'copy', (from, key, to, dest, opts, done) => {
    assert.deepEqual([from, key, to, dest, opts], ['test', source, 'test', target.key, { force: false }])
    done(null, {}, { statusCode: 200 })
  })
  await store.upload(target)
  exists = true
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  t.mock.method(globalThis, 'fetch', async () => new Response('different data'))
  await assert.rejects(store.upload(target), /SHA-256/)
  assert.equal(copy.mock.callCount(), 1)
})

test('large downloads retry an interrupted range and require every byte in order', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qiniu-read-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = await openQiniuStore(env)
  const target = { path: join(dir, 'installer'), key: 'stable/releases/example/installer' }
  const part = 8 * 1024 * 1024
  const bytes = Buffer.alloc(2 * part + 3)
  bytes[0] = 1
  bytes[part] = 2
  await writeFile(target.path, bytes)
  const reads = []
  let fault = 'disconnect'
  t.mock.method(globalThis, 'setTimeout', callback => callback())
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const [start, end] = headers.Range.slice(6).split('-').map(Number)
    reads.push(start)
    const data = bytes.subarray(start, end + 1)
    if (start === part && fault === 'disconnect') {
      fault = ''
      throw new Error('terminated')
    }
    const broken = start === 2 * part
    if (broken && fault === 'ignored') return new Response(data)
    return new Response(broken && fault === 'short' ? data.subarray(1) : data, {
      status: 206,
      headers: {
        'Content-Length': String(data.length),
        'Content-Range': `bytes ${broken && fault === 'shift' ? 0 : start}-${end}/${bytes.length}`,
      },
    })
  })
  assert.equal((await store.verify(target)).bytes, bytes.length)
  assert.deepEqual(reads, [0, part, 2 * part, part])
  for (fault of ['shift', 'ignored', 'short']) await assert.rejects(store.verify(target), /public range/)
  fault = ''
  bytes[bytes.length - 1] = 3
  await assert.rejects(store.verify(target), /SHA-256/)
})

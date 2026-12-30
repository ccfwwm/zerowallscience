import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'

const env = {
  QINIU_DOMAIN: 'example.invalid', QINIU_REGION: 'z0', QINIU_BUCKET: 'test',
  QINIU_ACCESS_KEY: 'fixture', QINIU_SECRET_KEY: 'fixture',
}
const asset = { key: 'stable/latest.yml', path: import.meta.filename, cacheControl: 'public,max-age=60,must-revalidate' }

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

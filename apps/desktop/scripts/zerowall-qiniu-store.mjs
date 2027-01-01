import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
const partBytes = 8 * 1024 * 1024
const parallelReads = 4
async function fileDigest(path) { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex') }

function cacheDirectives(header) {
  return header?.split(',').map(value => value.trim()).sort().join(',')
}

/**
 * Open the release store from explicit credentials. Errors omit secret values.
 * @param {NodeJS.ProcessEnv} env - Bucket, public origin and credentials.
 * @param {ReadonlyMap<string, string>} sources - Local paths mapped to verified immutable keys in the same bucket.
 * @returns {Promise<object>} Store with immutable upload, public verification and cache refresh operations.
 */
export async function openQiniuStore(env, sources = new Map()) {
  const qiniu = createRequire(import.meta.url)('qiniu')
  const requestTimeoutMs = Number(env.QINIU_REQUEST_TIMEOUT_MS ?? 120_000)
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 10_000 || requestTimeoutMs > 900_000) throw new Error('Invalid QINIU_REQUEST_TIMEOUT_MS')
  for (const name of ['QINIU_ACCESS_KEY', 'QINIU_SECRET_KEY', 'QINIU_BUCKET', 'QINIU_REGION', 'QINIU_DOMAIN']) if (!env[name]) throw new Error('Missing Qiniu setting: ' + name)
  const base = (/^https?:\/\//u.test(env.QINIU_DOMAIN) ? env.QINIU_DOMAIN : `https://${env.QINIU_DOMAIN}`).replace(/\/$/u, '')
  if (new URL(base).protocol !== 'https:') throw new Error('Public release requires HTTPS')
  const mac = new qiniu.auth.digest.Mac(env.QINIU_ACCESS_KEY, env.QINIU_SECRET_KEY)
  const config = new qiniu.conf.Config({ useHttpsDomain: true })
  qiniu.conf.RPC_TIMEOUT = requestTimeoutMs
  const regions = { 'cn-east-1': 'z0', 'cn-east-2': 'cnEast2', 'cn-north-1': 'z1', 'cn-south-1': 'z2', 'na0': 'na0', 'as0': 'as0', 'ap-southeast-1': 'as0' }
  const region = env.QINIU_REGION.replace(/^Zone_/u, '')
  config.zone = qiniu.zone['Zone_' + (regions[region] ?? region)]
  if (!config.zone) throw new Error('Unsupported Qiniu region')
  const manager = new qiniu.rs.BucketManager(mac, config)
  const uploader = new qiniu.form_up.FormUploader(config)
  const resumable = new qiniu.resume_up.ResumeUploader(config)
  manager._httpClient.timeout = requestTimeoutMs
  const sleep = ms => new Promise(accept => setTimeout(accept, ms))
  async function exists(key) {
    const status = await retryRead(key, () => new Promise((accept, reject) => {
      manager.stat(env.QINIU_BUCKET, key, (_error, _body, info) => {
        const code = info?.statusCode
        if (!Number.isInteger(code) || code <= 0 || code === 408 || code === 429 || (code >= 500 && code < 600)) {
          reject(new Error(`Qiniu stat failed (${code ?? 'network error'})`))
        } else accept(code)
      })
    }))
    if (status === 200) return true
    if (status === 612) return false
    throw new Error(`Qiniu stat ${key}: HTTP ${status}`)
  }
  async function listPrefix(prefix, timeoutMs) {
    manager._httpClient.timeout = timeoutMs
    const keys = []
    let marker
    do {
      const page = await new Promise((accept, reject) => manager.listPrefix(env.QINIU_BUCKET,
        { prefix, limit: 1000, ...(marker === undefined ? {} : { marker }) }, (error, body, info) => {
          if (error) reject(new Error('Qiniu list request failed'))
          else if (info?.statusCode !== 200) reject(new Error(`Qiniu list HTTP ${info?.statusCode ?? 'network error'}`))
          else accept(body ?? { items: [], marker: '' })
        }))
      keys.push(...(page.items ?? []).map(item => item.key).filter(key => typeof key === 'string'))
      const next = page.marker || undefined
      if (next !== undefined && next === marker) throw new Error('Qiniu list did not advance its marker')
      marker = next
    } while (marker !== undefined)
    return keys
  }
  async function retryRead(key, read) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        return await read()
      } catch (error) {
        if (attempt === 5) throw new Error(`${key}: ${error.message}`)
        await sleep(Math.min(10_000, 1000 * attempt))
      }
    }
  }
  function request(url, headers) {
    return fetch(`${url}?zws_verify=${Date.now()}`, {
      headers, redirect: 'error', signal: AbortSignal.timeout(requestTimeoutMs), cache: 'no-store',
    })
  }
  async function rangeDigest(key, url, bytes) {
    const hash = createHash('sha256')
    for (let offset = 0; offset < bytes; offset += parallelReads * partBytes) {
      const ranges = []
      for (let start = offset; start < bytes && ranges.length < parallelReads; start += partBytes) {
        const end = Math.min(start + partBytes, bytes) - 1
        ranges.push(retryRead(key, async () => {
          const response = await request(url, { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' })
          if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${bytes}`
            || Number(response.headers.get('content-length')) !== end - start + 1) {
            await response.body?.cancel()
            throw new Error(`Invalid public range ${start}-${end}, HTTP ${response.status}`)
          }
          const chunk = new Uint8Array(await response.arrayBuffer())
          if (chunk.length !== end - start + 1) throw new Error(`Incomplete public range ${start}-${end}`)
          return chunk
        }))
      }
      for (const chunk of await Promise.all(ranges)) hash.update(chunk)
    }
    return hash.digest('hex')
  }
  async function verify(asset) {
    const expected = { bytes: (await stat(asset.path)).size, sha256: await fileDigest(asset.path) }
    const url = `${base}/${asset.key}`
    if (asset.cacheControl === undefined && expected.bytes >= 2 * partBytes) {
      if (await rangeDigest(asset.key, url, expected.bytes) !== expected.sha256) {
        throw new Error(`${asset.key}: Public SHA-256 differs from local artifact`)
      }
    } else {
      await retryRead(asset.key, async () => {
        const response = await request(url)
        if (!response.ok || !response.body) throw new Error(`Public object HTTP ${response.status}`)
        if (asset.cacheControl !== undefined && cacheDirectives(response.headers.get('cache-control')) !== cacheDirectives(asset.cacheControl)) throw new Error('Public cache policy differs from mutable metadata policy')
        const hash = createHash('sha256'); let bytes = 0
        for await (const chunk of response.body) { bytes += chunk.length; hash.update(chunk) }
        if (bytes !== expected.bytes || hash.digest('hex') !== expected.sha256) throw new Error('Public size or SHA-256 differs from local artifact')
      })
    }
    return { key: asset.key, url, ...expected, verifiedAt: new Date().toISOString() }
  }
  async function upload(asset, mutable = false) {
    if (!mutable && await exists(asset.key)) {
      const receipt = await verify(asset)
      console.log(`Reuse immutable object: ${asset.key}`)
      return receipt
    }
    const source = !mutable && sources.get(asset.path)
    if (source && source !== asset.key) {
      const copied = await new Promise(accept => manager.copy(env.QINIU_BUCKET, source, env.QINIU_BUCKET, asset.key,
        { force: false }, (_error, _body, info) => accept(info?.statusCode === 200)))
      if (copied) {
        console.log('Copied immutable object: ' + asset.key)
        return
      }
      if (await exists(asset.key)) return verify(asset)
      console.log('Server copy unavailable. Uploading verified local file: ' + asset.key)
    }
    const size = (await stat(asset.path)).size
    const mime = asset.key.endsWith('.json') ? 'application/json; charset=utf-8' : asset.key.endsWith('.yml') ? 'text/yaml; charset=utf-8' : 'application/octet-stream'
    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        const policy = new qiniu.rs.PutPolicy({ scope: `${env.QINIU_BUCKET}:${asset.key}`, insertOnly: mutable ? 0 : 1, expires: 86400 })
        await new Promise((accept, reject) => {
          const done = (_error, _body, info) => info?.statusCode === 200 ? accept() : reject(new Error(`Upload HTTP ${info?.statusCode ?? 'network error'}`))
          if (size >= 2 * partBytes) {
            let last = -10
            const progress = (sent, total) => { const n = Math.floor(sent / total * 100); if (n >= last + 10) { console.log(`${asset.key}: ${n}%`); last = n } }
            const extra = qiniu.resume_up.PutExtra.create(asset.key.split('/').at(-1), {}, mime, asset.path + '.upload-progress.json', progress, partBytes, 'v2')
            resumable.putFile(policy.uploadToken(mac), asset.key, asset.path, extra, done)
          } else uploader.putFile(policy.uploadToken(mac), asset.key, asset.path, new qiniu.form_up.PutExtra('', {}, mime), done)
        })
        if (asset.cacheControl !== undefined) await new Promise((accept, reject) => {
          manager.changeHeaders(env.QINIU_BUCKET, asset.key, { 'Cache-Control': asset.cacheControl }, (_error, _body, info) =>
            info?.statusCode === 200 ? accept() : reject(new Error('Could not apply mutable metadata cache policy')))
        })
        console.log(`Uploaded: ${asset.key} (${size} bytes)`)
        return
      } catch (error) {
        // A completed upload can lose its response. Do not overwrite it.
        if (!mutable && await exists(asset.key)) return verify(asset)
        if (attempt === 8) throw new Error(`${asset.key}: ${error.message}`)
        console.log(`Retry ${asset.key}, attempt ${attempt + 1}`)
        await sleep(Math.min(30_000, 2000 * 2 ** (attempt - 1)))
      }
    }
  }
  async function refresh(keys) {
    const cdn = new qiniu.cdn.CdnManager(mac)
    return new Promise((accept, reject) => cdn.refreshUrls(keys.map(key => `${base}/${key}`), (_error, _body, info) => info?.statusCode >= 200 && info.statusCode < 300 ? accept() : reject(new Error(`CDN refresh HTTP ${info?.statusCode ?? 'network error'}`))))
  }
  return { base, exists, listPrefix, upload, verify, refresh }
}

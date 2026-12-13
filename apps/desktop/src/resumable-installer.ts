/** Partial files are keyed by the verified installer digest and never passed to the installer. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DesktopUpdateIndex } from './signed-update-index.ts'

type Installer = DesktopUpdateIndex['installer']
interface Transfer {
  readonly signal: AbortSignal
  readonly request: (url: string, options: RequestInit) => Promise<Response>
  readonly progress: (bytes: number) => void
  readonly idleMs: number
}

async function partialSize(path: string): Promise<number> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid update cache file')
    return info.size
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 0
    throw error
  }
}

async function matches(file: string, installer: Installer, signal: AbortSignal): Promise<boolean> {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  for await (const chunk of createReadStream(file, { signal })) {
    sha256.update(chunk as Buffer)
    sha512.update(chunk as Buffer)
  }
  return sha256.digest('hex') === installer.sha256 && sha512.digest('base64') === installer.sha512
}

async function transfer(url: string, path: string, size: number, total: number, options: Transfer): Promise<void> {
  const idle = new AbortController()
  const signal = AbortSignal.any([options.signal, idle.signal])
  const timer = setTimeout(() => idle.abort(new Error('Installer download timed out')), options.idleMs)
  try {
    const response = await options.request(url, {
      signal, cache: 'no-store', credentials: 'omit',
      headers: size === 0 ? {} : { Range: 'bytes=' + size + '-' },
    })
    timer.refresh()
    if (!response.body || (response.status !== 200 && response.status !== 206)) {
      throw new Error('Installer download failed with HTTP ' + response.status)
    }
    if (response.status === 206 && response.headers.get('content-range') !== 'bytes ' + size + '-' + (total - 1) + '/' + total) {
      throw new Error('Unexpected installer byte range')
    }
    let offset = response.status === 206 ? size : 0
    const file = await open(path, offset === 0 ? 'w' : 'a', 0o600)
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted()
        timer.refresh()
        if (offset + chunk.byteLength > total) throw new Error('Installer exceeds signed size')
        await file.writeFile(chunk)
        offset += chunk.byteLength
        options.progress(offset)
      }
      if (offset !== total) throw new Error('Incomplete installer download')
      await file.sync()
    } finally {
      await file.close()
    }
  } finally {
    clearTimeout(timer)
    idle.abort()
  }
}

/**
 * Move a complete download into the updater cache after matching both signed hashes.
 * @param installer - Authorized URLs, size and digests from the verified index.
 * @param destination - Updater-owned temporary installer on the same volume as the pending directory.
 * @param options - Transport, cancellation, progress and inactivity deadline.
 * @returns Updater destination ready for platform checks.
 */
export async function downloadInstaller(installer: Installer, destination: string, options: Transfer): Promise<string> {
  const root = join(dirname(destination), '..', 'zerowall-partials')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const path = join(root, installer.sha256 + '.part')
  const sources = installer.mirror ? [installer.url, installer.mirror] : [installer.url]
  const errors: unknown[] = []
  for (const url of sources) {
    options.signal.throwIfAborted()
    try {
      let size = await partialSize(path)
      if (size > installer.bytes || (size === installer.bytes && !await matches(path, installer, options.signal))) {
        await rm(path)
        size = 0
      }
      if (size < installer.bytes) {
        await transfer(url, path, size, installer.bytes, options)
        if (!await matches(path, installer, options.signal)) {
          await rm(path)
          throw new Error('Downloaded installer digest mismatch')
        }
      }
      options.signal.throwIfAborted()
      await rename(path, destination)
      return destination
    } catch (error) {
      options.signal.throwIfAborted()
      errors.push(error)
    }
  }
  throw new AggregateError(errors, 'Unable to download a verified desktop installer')
}

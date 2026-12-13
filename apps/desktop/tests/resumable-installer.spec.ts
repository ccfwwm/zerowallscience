import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { downloadInstaller } from '../src/resumable-installer.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), '科研 下载-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const destination = join(root, 'pending', 'installer')
  await mkdir(join(root, 'pending'))
  const installer = {
    url: 'https://primary.invalid/setup', mirror: 'https://secondary.invalid/setup', bytes: 6,
    sha256: createHash('sha256').update('abcdef').digest('hex'),
    sha512: createHash('sha512').update('abcdef').digest('base64'),
  }
  const partial = join(root, 'zerowall-partials', installer.sha256 + '.part')
  const controller = new AbortController()
  const options = { idleMs: 5000, signal: controller.signal, progress: vi.fn() }
  return { destination, partial, installer, options, controller }
}

it('continues a truncated primary response from the signed mirror', async () => {
  const { destination, installer, options } = await fixture()
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url === installer.url) return new Response('abc')
    expect(url).toBe(installer.mirror)
    expect(init.headers).toEqual({ Range: 'bytes=3-' })
    return new Response('def', { status: 206, headers: { 'Content-Range': 'bytes 3-5/6' } })
  })
  await downloadInstaller(installer, destination, { ...options, request })
  expect(await readFile(destination, 'utf8')).toBe('abcdef')
  expect(request).toHaveBeenCalledTimes(2)
  expect(options.progress).toHaveBeenLastCalledWith(6)
})

it('keeps bytes on cancellation, then replaces them if the server ignores Range', async () => {
  const { destination, partial, installer, options, controller } = await fixture()
  const request = vi.fn(async () => new Response('abc'))
  options.progress.mockImplementation(() => controller.abort())
  await expect(downloadInstaller(installer, destination, { ...options, request })).rejects.toMatchObject({ name: 'AbortError' })
  expect(request).toHaveBeenCalledTimes(1)
  expect(await readFile(partial, 'utf8')).toBe('abc')
  await downloadInstaller(installer, destination, { ...options, signal: new AbortController().signal,
    request: async (_url, init) => {
      expect(init.headers).toEqual({ Range: 'bytes=3-' })
      return new Response('abcdef')
    },
  })
  expect(await readFile(destination, 'utf8')).toBe('abcdef')
})

it('rejects an inconsistent byte range, a corrupt mirror and an oversized replacement', async () => {
  const { destination, installer, options, partial } = await fixture()
  const request = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(new Response('abc'))
    .mockResolvedValueOnce(new Response('def', { status: 206, headers: { 'Content-Range': 'bytes 0-2/6' } }))
    .mockResolvedValueOnce(new Response('abcdefg'))
    .mockResolvedValueOnce(new Response('000000'))
  await expect(downloadInstaller(installer, destination, { ...options, request })).rejects.toThrow('verified desktop installer')
  expect(await readFile(partial, 'utf8')).toBe('abc')
  await expect(downloadInstaller(installer, destination, { ...options, request })).rejects.toThrow('verified desktop installer')
  await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(partial)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reuses a verified full partial and refuses a mismatching second digest', async () => {
  const { destination, partial, installer, options } = await fixture()
  const request = vi.fn(async () => new Response('abcdef'))
  await mkdir(join(destination, '../../zerowall-partials'))
  await writeFile(partial, 'abcdef')
  await downloadInstaller(installer, destination, { ...options, request })
  expect(request).not.toHaveBeenCalled()
  await rm(destination)
  await expect(downloadInstaller({ ...installer, sha512: 'mismatch' }, destination, { ...options, request })).rejects.toThrow()
  await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
})

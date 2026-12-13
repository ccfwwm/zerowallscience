import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runtimeAssetsRoot, verifiedUvExecutable } from '../src/host/uv-runtime.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), '平台 资源-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it('selects the current npm payload and keeps the native Desktop layout', async () => {
  const root = await fixture()
  expect(runtimeAssetsRoot(root, 'linux-x64')).toBe(root)
  await mkdir(join(root, 'targets'))
  expect(runtimeAssetsRoot(root, 'win32-x64')).toBe(root)
  for (const target of ['linux-x64', 'darwin-x64', 'darwin-arm64']) {
    expect(runtimeAssetsRoot(root, target)).toBe(join(root, 'targets', target))
  }
  expect(runtimeAssetsRoot(root, 'linux-arm64')).not.toBe(root)
})

it('rejects changed uv bytes and preserves the read-only package file', async () => {
  const root = await fixture()
  const binary = join(root, 'uv')
  await writeFile(binary, 'sample', { mode: 0o600 })
  const digest = createHash('sha256').update('sample').digest('hex')
  await expect(verifiedUvExecutable(binary, 'incorrect', root)).rejects.toThrow('checksum')
  const path = await verifiedUvExecutable(binary, digest, root)
  expect(await readFile(path, 'utf8')).toBe('sample')
  if (process.platform === 'win32') expect(path).toBe(binary)
  else {
    expect((await stat(path)).mode & 0o100).toBe(0o100)
    expect((await stat(binary)).mode & 0o100).toBe(0)
    expect(await verifiedUvExecutable(path, digest, root)).toBe(path)
  }
})

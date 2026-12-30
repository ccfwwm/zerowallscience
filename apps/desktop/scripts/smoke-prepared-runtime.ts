/** Check payloads and Host boot with private native-cache and Harness directories. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { readPrimaryRuntime } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { runtimeArchivePath } from '../../desktop-host/src/cli.ts'
import { desktopNodeEnvironment, readHostNodeIdentity } from '../src/node-environment.ts'
import { hostRuntimeTarget, resolveHostRuntime, type HostRuntimeCompatibility, type HostRuntimeResolution } from '../src/host-runtime.ts'
import type { DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { smokeDesktopRuntime } from './smoke-runtime.ts'
import { verifyRuntimeArchive } from './verify-runtime-archive.ts'

/**
 * Exercise real runtime files and Host composition, including the complete physical Host directory when packaged.
 * @param root Prepared or unpacked dsh directory.
 * @param node Standalone target Node executable.
 * @param resourcesRuntime External runtime directory beside the archive.
 * @param descriptor Runtime descriptor already verified against the selected target, which may differ from the build host.
 * @returns Resolves after archive verification and runtime checks. Windows cross-builds defer execution to the target host.
 */
export async function smokePreparedRuntime(
  root: string, node: string, resourcesRuntime: string, descriptor: DesktopRuntimeDescriptor,
): Promise<void> {
  const cache = await mkdtemp(join(tmpdir(), 'desktop-native-smoke-'))
  const environment = desktopNodeEnvironment(node, undefined, { ...scrubWindowsSigningEnvironment(process.env), NODE_OPTIONS: '',
    NARB_NATIVE_CACHE_DIR: cache, NARB_DISABLE_NATIVE_CACHE: '0' })
  try {
    const nodeEnvironment = desktopNodeEnvironment(node, join(resourcesRuntime, 'bin'), environment)
    const archive = runtimeArchivePath(root)
    if (archive !== undefined) await verifyRuntimeArchive(archive, descriptor)
    if (process.platform === 'win32' && descriptor.platform === 'win32' && descriptor.arch !== process.arch) {
      console.log('desktop runtime: Windows execution deferred to the ' + descriptor.arch + ' host')
      return
    }
    const { stdout } = await promisify(execFile)(node, [
      '--expose-internals', resolve(import.meta.dirname, '../tests/fixtures/runtime-payload-smoke.mjs'), root, resourcesRuntime,
    ], { timeout: 120_000, windowsHide: true,
      env: nodeEnvironment }).catch((error: unknown) => {
      if (error instanceof Error) {
        if ('stdout' in error && typeof error.stdout === 'string') process.stdout.write(error.stdout)
        if ('stderr' in error && typeof error.stderr === 'string') process.stderr.write(error.stderr)
        if ('killed' in error && 'signal' in error) {
          process.stderr.write(`runtime payload: killed=${String(error.killed)}, signal=${String(error.signal)}\n`)
        }
      }
      throw error
    })
    process.stdout.write(stdout)
    let hostRuntimeResolver: ((storeRoot: string) => Promise<HostRuntimeResolution>) | undefined
    const productVersion = descriptor.release.productVersion ?? descriptor.release.version
    const target = hostRuntimeTarget(descriptor.platform, descriptor.arch, productVersion)
    if (target !== undefined) {
      const libreOffice = join(root, 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'package.json')
      const kit = JSON.parse(await readFile(libreOffice, 'utf8')) as { version?: string }
      const primary = await readPrimaryRuntime(join(resourcesRuntime, 'primary-runtime'))
      const identity = readHostNodeIdentity(resourcesRuntime)
      if (!kit.version || !primary.pnpm || identity.node !== descriptor.release.nodeVersion) {
        throw new Error('desktop runtime: bundled Host Runtime compatibility metadata is incomplete')
      }
      const electron = createRequire(import.meta.url)('electron/package.json') as { version: string }
      const expected: HostRuntimeCompatibility = {
        productVersion,
        dshVersion: descriptor.release.version,
        hostProtocolVersion: String(descriptor.release.hostProtocolVersion),
        electronVersion: electron.version,
        nodeVersion: identity.node,
        nodeAbi: identity.nodeAbi,
        libreOfficeKitVersion: kit.version,
        pnpmVersion: primary.pnpm,
        pythonVersion: primary.python,
        platform: target.platform,
        arch: target.arch,
      }
      hostRuntimeResolver = async (storeRoot) => {
        const result = await resolveHostRuntime({ storeRoot, bundledRoot: root,
          bundledVersion: descriptor.release.hostRuntimeVersion ?? productVersion, expected })
        if (result.selection.source !== 'bundled' || result.selection.runtimeDir !== root || result.state?.active.path !== 'bundled') {
          throw new Error('desktop runtime: Bootstrap selected an unexpected runtime')
        }
        return result
      }
    }
    await smokeDesktopRuntime(root, node, descriptor, environment, resourcesRuntime, hostRuntimeResolver)
  } finally {
    await rm(cache, { recursive: true, force: true })
  }
}

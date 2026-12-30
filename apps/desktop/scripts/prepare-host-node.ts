/** Verify the standalone Host interpreter while preparing application resources. */

import { execFileSync } from 'node:child_process'
import { readPrimaryRuntime } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { bundledNodeExecutable, desktopNodeEnvironment } from '../src/node-environment.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

/**
 * Bind the Host Node identity to the target payload. A Windows cross-build defers execution to target qualification.
 * @param primary - Selected primary-runtime directory.
 * @param target - Execution platform and CPU of the packaged application.
 * @returns Validated versions to publish after all preparation steps have succeeded.
 */
export async function prepareHostNode(primary: string, target: { platform: NodeJS.Platform; arch: string }) {
  const { node, pnpm, platform, arch } = await readPrimaryRuntime(primary)
  if (platform !== target.platform || arch !== target.arch) throw new Error('desktop runtime: primary-runtime target mismatch')
  if (pnpm === undefined) throw new Error('desktop runtime: primary-runtime manifest has no pnpm version')
  if (node === undefined) throw new Error('desktop runtime: primary-runtime manifest has no Node version')
  const executable = bundledNodeExecutable(primary, platform)
  if (process.platform === 'win32' && platform === 'win32' && arch !== process.arch) {
    // Node 24 uses NODE_MODULE_VERSION 137 on both Windows architectures.
    if (!node.startsWith('24.')) throw new Error('desktop runtime: unsupported Node ABI for Windows cross-build')
    return { schemaVersion: 1, node, nodeAbi: '137', pnpm }
  }
  const environment = desktopNodeEnvironment(executable, undefined, scrubWindowsSigningEnvironment(process.env))
  delete environment.NODE_OPTIONS
  delete environment.NODE_PATH
  const output = execFileSync(executable, ['-p',
    '[process.release.name, process.versions.node, process.versions.modules, process.platform, process.arch, process.versions.electron].join(" ")'],
  { encoding: 'utf8', env: environment, timeout: 30_000, windowsHide: true })
  const [runtime, version, nodeAbi, os, cpu, electron] = output.trim().split(' ')
  if (runtime !== 'node' || electron !== undefined || os !== platform || cpu !== arch || version !== node || !nodeAbi || !/^\d+$/u.test(nodeAbi)) {
    throw new Error('desktop runtime: Host Node executable does not match the selected target and version')
  }
  return { schemaVersion: 1, node, nodeAbi, pnpm }
}

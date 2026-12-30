/** Standalone Desktop Node.js selection and private package-script launchers. */

import { readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { z } from 'zod'

const hostNodeIdentity = z.object({ node: z.string().regex(/^\d+\.\d+\.\d+$/u), nodeAbi: z.string().regex(/^\d+$/u) })

/**
 * Resolve the read-only Node shared by the bundled Host and tool installations.
 * @param primary - Installed primary-runtime directory.
 * @param platform - Target OS, including cross-builds.
 * @returns The executable in application resources, independent of PATH and user-managed installs.
 */
export function bundledNodeExecutable(primary: string, platform: NodeJS.Platform): string {
  return join(primary, 'dependencies', 'node', 'bin', platform === 'win32' ? 'node.exe' : 'node')
}

/**
 * Load the version and module ABI recorded by the preparation probe without spawning another process.
 * @param directory - Runtime resources directory or unpackaged development project.
 * @returns Bundled Host Node identity.
 */
export function readHostNodeIdentity(directory: string): { node: string; nodeAbi: string } {
  return hostNodeIdentity.parse(JSON.parse(readFileSync(join(directory, 'versions.json'), 'utf8')))
}

/**
 * Keep private Node launchers scoped to package installation.
 * @param executable - Standalone Node executable.
 * @param bin - Optional package-script launcher directory.
 * @param environment - Caller environment preserved for plugin execution.
 * @returns A copy without inherited Electron Node mode or stale launcher overrides.
 */
export function desktopNodeEnvironment(executable: string, bin: string | undefined, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = Object.fromEntries(Object.entries(environment).filter(([name]) =>
    !/^(?:ELECTRON_RUN_AS_NODE|DSH_DESKTOP_NODE_EXECUTABLE)$/iu.test(name)))
  if (bin !== undefined) {
    result.DSH_DESKTOP_NODE_EXECUTABLE = executable
    result.PATH = `${bin}${delimiter}${environment.PATH ?? environment.Path ?? ''}`
  }
  return result
}

/** Build and launch the unpackaged Electron shell against the current workspace. */

import { pnpmInvocation } from '../../../scripts/pnpm-invocation.ts'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import type { DesktopRelease } from '../src/release.ts'
import { desktopTargetPlatform, developmentRuntimeDirectory, resolveDesktopBuildTarget } from './desktop-build-paths.mjs'
import { prepareDevelopmentProject } from './development-project.ts'
import { prepareDevelopmentApp } from './development-app.ts'
import { prepareDevelopmentElectron } from './development-electron.ts'
import { isFocusPatchSupported } from '../packaging/electron-focus-patch/patch.ts'
import { prepareDevelopmentState } from './development-state.ts'
import { nativeBuildEnvironment } from './native-package-builds.mjs'
import { prepareHostNode } from './prepare-host-node.ts'
import { preparePrimaryRuntime } from './prepare-primary-runtime.ts'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
const BUILD_ROOT = join(APP_ROOT, '.desktop-build')
const DEVELOPMENT_ROOT = join(BUILD_ROOT, 'development')

interface PackageManifest {
  readonly version?: string
}

function packageVersion(path: string, subject: string): string {
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
  if (typeof manifest.version !== 'string') throw new Error(`desktop development: ${subject} has no version`)
  return manifest.version
}

function debugPort(name: string, fallback: number): number {
  const value = process.env[name]
  if (value === undefined || value === '') return fallback
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`desktop development: ${name} must be an integer from 1 through 65535`)
  }
  return port
}

async function run(command: string, args: readonly string[], cwd: string, environment = process.env): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env: environment, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`desktop development: ${args.join(' ')} exited with ${String(code ?? signal)}`))
    })
  })
}

async function runPackageScript(script: string, cwd: string): Promise<void> {
  const invocation = pnpmInvocation(['run', script])
  await run(invocation.command, invocation.args, cwd)
}

async function launchElectron(electron: string, arch: string, primaryRuntime: string): Promise<void> {
  const mainPort = debugPort('DSH_DESKTOP_MAIN_INSPECT_PORT', 9229)
  const rendererPort = debugPort('DSH_DESKTOP_RENDERER_DEBUG_PORT', 9222)
  const hostPort = debugPort('DSH_DESKTOP_HOST_INSPECT_PORT', 9230)
  const { home, userData } = prepareDevelopmentState(APP_ROOT)
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: home,
    DSH_DESKTOP_PRIMARY_RUNTIME_DIR: primaryRuntime,
    DSH_DESKTOP_HOST_INSPECT_PORT: String(hostPort),
    DSH_DESKTOP_OPEN_DEVTOOLS: process.env.DSH_DESKTOP_OPEN_DEVTOOLS ?? '1',
    ELECTRON_ENABLE_LOGGING: process.env.ELECTRON_ENABLE_LOGGING ?? '1',
  }
  console.log(`desktop development: DSH_HOME=${home}`)
  console.log(`desktop development: userData=${userData}`)
  console.log(`desktop development: inspectors main=${String(mainPort)}, renderer=${String(rendererPort)}, host=${String(hostPort)}`)
  if (process.platform === 'darwin') {
    const executable = prepareDevelopmentApp({ electron, arch, appRoot: APP_ROOT, directory: DEVELOPMENT_ROOT, home, userData,
      mainPort, rendererPort, hostPort, primaryRuntime, openDevtools: environment.DSH_DESKTOP_OPEN_DEVTOOLS! })
    await run(executable, [], APP_ROOT, environment)
    return
  }
  const runtime = isFocusPatchSupported(process.platform, arch)
    ? prepareDevelopmentElectron({ electron, directory: DEVELOPMENT_ROOT, platform: process.platform, arch })
    : electron
  if (runtime === electron) {
    console.warn(`desktop development: no focus patch for ${process.platform}/${arch}; the development runtime keeps stock focus routing`)
  }
  await run(runtime, [
    `--inspect=127.0.0.1:${String(mainPort)}`,
    `--remote-debugging-port=${String(rendererPort)}`,
    `--user-data-dir=${userData}`,
    APP_ROOT,
  ], APP_ROOT, environment)
}

async function main(): Promise<void> {
  process.env.DSH_CLIENT_TITLE ??= 'ZeroWall Science'
  const { values } = parseArgs({ options: { 'skip-build': { type: 'boolean', default: false } } })
  if (!values['skip-build']) {
    await runPackageScript('build:artifacts', REPOSITORY_ROOT)
    await runPackageScript('build', APP_ROOT)
    // Without a C++ toolchain, development uses the consumers' unavailable-addon fallbacks.
    if (process.platform === 'darwin' || process.platform === 'win32') await runPackageScript('build:native', APP_ROOT).catch((error: unknown) => {
      console.warn(`desktop development: shared-texture addons not built: ${error instanceof Error ? error.message : String(error)}`)
    })
    // On Windows the capture helper is Desktop's own child, loaded from its package directory; it builds in packaging's
    // environment, the MSVC developer environment for this architecture. Without the helper, previews report it missing.
    if (process.platform === 'win32') {
      try {
        await run(process.execPath, [join(REPOSITORY_ROOT, 'packages/computer-use/app-cast/native/build.mjs'), '--arch', process.arch],
          REPOSITORY_ROOT, nativeBuildEnvironment(process.arch))
      } catch (error) {
        console.warn(`desktop development: application capture helper not built: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  for (const path of [
    join(APP_ROOT, 'lib', 'main.js'),
    join(REPOSITORY_ROOT, 'apps', 'desktop-host', 'lib', 'index.js'),
  ]) {
    if (!existsSync(path)) throw new Error(`desktop development: missing built artifact ${path}`)
  }
  const version = packageVersion(join(REPOSITORY_ROOT, 'apps', 'cli', 'package.json'), 'bundled core')
  const productVersion = packageVersion(join(APP_ROOT, 'package.json'), 'desktop package')
  const pnpmVersion = packageVersion(join(APP_ROOT, 'node_modules', 'pnpm', 'package.json'), 'pnpm package')
  const electron: unknown = createRequire(import.meta.url)('electron')
  if (typeof electron !== 'string') throw new Error('desktop development: electron executable is unavailable')
  // Under Rosetta, x64 Node can launch an arm64 Electron.
  const arch = execFileSync(electron, ['-p', 'process.arch'],
    { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).trim()
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`desktop development: cannot determine the architecture of ${electron}`)
  const target = resolveDesktopBuildTarget(process.env, process.platform, arch)
  const primaryRuntime = process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR ?? developmentRuntimeDirectory(process.env, process.platform, arch)
  if (process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR === undefined) await preparePrimaryRuntime({ target })
  const versions = await prepareHostNode(primaryRuntime, desktopTargetPlatform(target))
  const release: DesktopRelease = {
    schemaVersion: 1,
    version,
    productVersion,
    hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    nodeVersion: versions.node,
    pnpmVersion,
  }
  prepareDevelopmentProject({
    projectDir: join(DEVELOPMENT_ROOT, 'project'),
    cliDir: join(REPOSITORY_ROOT, 'apps', 'cli'),
    hostDir: join(REPOSITORY_ROOT, 'apps', 'desktop-host'),
    dependencyDir: join(REPOSITORY_ROOT, 'node_modules', '.pnpm', 'node_modules'),
    release,
    target,
  })
  writeFileSync(join(DEVELOPMENT_ROOT, 'project', 'versions.json'), `${JSON.stringify(versions, undefined, 2)}\n`)
  await launchElectron(electron, arch, primaryRuntime)
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})

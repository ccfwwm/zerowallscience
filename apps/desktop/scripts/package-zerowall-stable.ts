/** Package ZeroWall with Ed25519 updates and optional per-build Windows Authenticode signatures. */
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync, copyFileSync } from 'node:fs'
import { desktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { parseArgs } from 'node:util'
import { packageTarget, resolveDesktopPackageTarget } from './package-target.ts'
import { localUnsignedPackageEnvironment, validateDesktopPackageEnvironment } from './desktop-package-environment.mjs'
import { createPackagingRun } from './packaging-run.mjs'
import { requireDesktopToolchain } from './desktop-toolchain-preflight.ts'
import { resolveZeroWallReleaseConfig } from './zerowall-release-config.mjs'
import { desktopBuildCommitEnvironment, readDesktopBuildCommit } from './desktop-build-commit.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values } = parseArgs({ options: {
  target: { type: 'string', default: 'win-x64' },
  dir: { type: 'boolean', default: false },
  check: { type: 'boolean', default: false },
  'self-sign': { type: 'boolean', default: false },
} })
const target = resolveDesktopPackageTarget(values.target)
if (values['self-sign'] && (target.name !== 'win-x64' || values.dir)) {
  throw new Error('--self-sign requires a complete win-x64 installer')
}
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string
const release = JSON.parse(readFileSync(join(root, 'config/zerowall-release.json'), 'utf8')) as { mandatoryPolicyOrigin: string }
if (!/^9\.\d+\.\d+$/u.test(version)) throw new Error('ZeroWall stable packaging requires a stable 9.x product version')
const official = target.platform !== 'darwin'
const environment: NodeJS.ProcessEnv = { ...localUnsignedPackageEnvironment(),
  ...desktopBuildCommitEnvironment(readDesktopBuildCommit(resolve(root,
    '../..'))),
  ZEROWALL_OFFICIAL_UNSIGNED: official ? '1' : '0', ZEROWALL_MAC_PREVIEW: official ? '0' : '1', DSH_DESKTOP_APP_ID: 'com.zerowall.science', DSH_DESKTOP_UPDATE_PROVIDER: 'qiniu',
  DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DSH_DESKTOP_UPDATE_CHANNEL: 'latest', DSH_CLIENT_VERSION: version,
  DSH_DESKTOP_BUILD_VERSION: version, DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: release.mandatoryPolicyOrigin,
  DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: '{}' }
if (official) resolveZeroWallReleaseConfig(environment, target.platform, target.arch)
validateDesktopPackageEnvironment(environment, target, { unsigned: true })
await requireDesktopToolchain(target.platform, environment)
if (!values.check) {
  const run = createPackagingRun(join(root, '.desktop-build/packaging-runs'), { target: target.name, version, productVersion: version,
    unsigned: true,
    officialUnsigned: official,
    directory: values.dir,
    prepareOnly: false,
    node: process.version },
  { parallel: true,
    secrets: [] })
  environment.DSH_DESKTOP_PACKAGING_RUN_DIR = run.directory
  process.env.DSH_DESKTOP_PACKAGING_RUN_DIR = run.directory
  let success = false
  try {
    await packageTarget({ target, unsigned: true, windowsSelfSign: values['self-sign'], directory: values.dir, prepareOnly: false, skipNotarization: false,
      check: false, requestedBuildVersion: undefined }, environment, run)
    const paths = desktopTargetBuildPaths(target.name, environment)
    if (!values.dir && target.platform === 'win32') copyFileSync(join(paths.dsh, 'bundled-plugins.json'), join(paths.unsignedArtifacts, `zerowall-science-${version}-win-x64.exe.plugins.json`))
    success = true
  } finally { run.finish(success) }
}

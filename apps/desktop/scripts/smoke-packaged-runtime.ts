/** Validate the assembled application, including native Office conversion outside ASAR. */
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths, unpackedDesktopPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { bundledNodeExecutable } from '../src/node-environment.ts'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const windows = target.startsWith('win-')
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const { executable, resources } = unpackedDesktopPaths(artifacts, target)
const { release } = readDesktopRuntime(paths.dsh)
const descriptor = await verifyDesktopRuntime(paths.dsh, release.productVersion ?? release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(dirname(executable))
const runtime = join(resources, 'runtime')
const node = bundledNodeExecutable(join(runtime, 'primary-runtime'), descriptor.platform)
await smokePreparedRuntime(join(resources, 'app.asar.unpacked', 'dsh'), node, runtime, descriptor)

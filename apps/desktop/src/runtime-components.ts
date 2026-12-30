/** Independently versioned parts of a complete, restart-activated desktop generation. */
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gte, valid, gt } from 'semver'
import { z } from 'zod'
import { bundledNodeExecutable } from './node-environment.ts'
import type { HostRuntimeCompatibility, HostRuntimeManifest, HostRuntimeSelection } from './host-runtime.ts'

/** Fixed channel names accepted from the isolated Desktop renderer. */
export const runtimeComponent = z.enum(['dsh', 'frontend', 'host-node', 'tool-node', 'pnpm', 'python', 'office'])
const version = z.string().refine(value => valid(value) !== null)

/** Extra signed fields. Older feeds retain their exact carrier checks. */
export const componentRelease = z.strictObject({
  target: runtimeComponent,
  frontend: version,
  hostNode: version,
  toolNode: version,
  includeHostNode: z.boolean(),
  includeTools: z.boolean(),
})

type Component = z.infer<typeof runtimeComponent>
type Versions = Record<Component, string>

/**
 * Resolve the version displayed for each selectable part.
 * @param installed - Immutable facts of the installed shell.
 * @param release - Authenticated external generation, if selected.
 * @returns Actual versions of the selected components.
 */
export function runtimeVersions(installed: HostRuntimeCompatibility, release?: HostRuntimeManifest): Versions {
  const facts = release ?? installed
  return {
    dsh: facts.dshVersion,
    frontend: release?.components?.frontend ?? installed.frontendVersion ?? installed.dshVersion,
    'host-node': release?.components?.hostNode ?? installed.nodeVersion ?? '',
    'tool-node': release?.components?.toolNode ?? installed.toolNodeVersion ?? installed.nodeVersion ?? '',
    pnpm: facts.pnpmVersion, python: facts.pythonVersion, office: facts.libreOfficeKitVersion,
  }
}

/**
 * Check protocol, deployment and executable compatibility before downloading or executing a generation.
 * @param release - Signed manifest.
 * @param installed - Bundled facts, independent of the active external generation.
 * @returns Whether this carrier can start the runtime.
 */
export function acceptsRuntime(release: HostRuntimeManifest, installed: HostRuntimeCompatibility): boolean {
  if (release.platform !== installed.platform || release.arch !== installed.arch
    || release.hostProtocolVersion !== installed.hostProtocolVersion || release.nodeAbi !== installed.nodeAbi) return false
  const parts = release.components
  if (!parts) return release.productVersion === installed.productVersion && release.electronVersion === installed.electronVersion
    && release.dshVersion === installed.dshVersion && release.libreOfficeKitVersion === installed.libreOfficeKitVersion
    && release.pnpmVersion === installed.pnpmVersion && release.pythonVersion === installed.pythonVersion
  const base = runtimeVersions(installed)
  const next = runtimeVersions(installed, release)
  return gte(installed.productVersion, release.productVersion) && installed.productVersion.split('.')[0] === release.productVersion.split('.')[0]
    && installed.electronVersion.split('.')[0] === release.electronVersion.split('.')[0]
    && release.dshVersion.split('.').slice(0, 2).join('.') === installed.dshVersion.split('.').slice(0, 2).join('.')
    && (parts.includeHostNode || next['host-node'] === base['host-node'])
    && (parts.includeTools || next['tool-node'] === base['tool-node'] && next.pnpm === base.pnpm && next.python === base.python)
    && runtimeComponent.options.every(key => valid(base[key]) !== null && gte(next[key], base[key]))
}

/**
 * List every changed version before asking the user to stage the complete generation.
 * @param active - Running component versions.
 * @param candidate - Signed release metadata.
 * @param expected - Bundled version facts.
 * @returns Confirmable changes. A rollback disguised as a newer generation is rejected.
 */
export function componentChanges(active: Versions, candidate: HostRuntimeManifest, expected: HostRuntimeCompatibility) {
  const versions = runtimeVersions(expected, candidate)
  const changes = runtimeComponent.options.flatMap((name) => {
    if (active[name] === versions[name]) return []
    if (!gt(versions[name], active[name])) throw new Error('Host update would downgrade ' + name)
    return [{ name, from: active[name], to: versions[name] }]
  })
  if (candidate.components && !changes.some(change => change.name === candidate.components?.target)) {
    throw new Error('Host update leaves the requested component unchanged')
  }
  return changes
}

/**
 * Resolve executable paths exclusively inside the authenticated, link-free generation.
 * @param root - Verified runtime root.
 * @param manifest - Trusted release descriptor.
 * @returns Executable overrides and package path selected for one launch.
 */
export async function externalRuntime(root: string, manifest: HostRuntimeManifest): Promise<HostRuntimeSelection> {
  const selection: HostRuntimeSelection = { runtimeDir: root, source: 'external', version: manifest.runtimeVersion }
  const parts = manifest.components
  if (!parts) return selection
  const modules = join(root, 'node_modules', '@deepseek-ai')
  for (const [name, expected] of [['dsh', manifest.dshVersion], ['dsh-desktop-host', manifest.dshVersion],
    ['dsh-web-frontend', parts.frontend], ['libreoffice-kit', manifest.libreOfficeKitVersion]] as const) {
    const pkg: unknown = JSON.parse(await readFile(join(modules, name, 'package.json'), 'utf8'))
    z.object({ name: z.literal('@deepseek-ai/' + name), version: z.literal(expected) }).parse(pkg)
  }
  await access(join(modules, 'dsh-web-frontend', 'dist', 'index.html'))
  const tools = join(root, 'tools', 'primary-runtime')
  const node = join(root, 'host-node', manifest.platform === 'win32' ? 'node.exe' : 'node')
  if (parts.includeHostNode) await access(node)
  if (parts.includeTools) {
    const metadata: unknown = JSON.parse(await readFile(join(tools, 'runtime.json'), 'utf8'))
    z.object({ platform: z.literal(manifest.platform), arch: z.literal(manifest.arch), node: z.literal(parts.toolNode),
      python: z.literal(manifest.pythonVersion), pnpm: z.literal(manifest.pnpmVersion) }).parse(metadata)
    await access(bundledNodeExecutable(tools, manifest.platform))
    await access(join(tools, 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  }
  return { ...selection, manifest, ...(parts.includeTools ? { tools } : {}), ...(parts.includeHostNode ? { hostNodePath: node } : {}) }
}

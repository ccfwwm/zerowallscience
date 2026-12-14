/** Retire Desktop-managed plugin installations after a replacement has booted. */
import { lstat, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { gt, valid } from 'semver'
import { businessGenerationDependencies, businessGenerationDir, readBusinessUpdateState } from '@deepseek-ai/dsh-app-boot'
import { RETIRED_WINDOWS_COMPUTER_USE_VERSIONS, WINDOWS_COMPUTER_USE, ZEROWALL_PROFILE_OVERRIDES } from './default-plugins.ts'

const generationName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const managedFiles = new Set(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.patch.yml', 'seal.json'])
const managedDirectories = new Set(['node_modules', '.plugin-manager'])

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Refuse redirected ancestors before inspecting or removing a generated directory. */
async function generationRoot(profile: string): Promise<string | undefined> {
  let path = profile
  for (const name of ['.business-updates', 'generations']) {
    path = join(path, name)
    const info = await lstat(path).catch((error: unknown) => {
      if (missing(error)) return undefined
      throw error
    })
    if (!info?.isDirectory() || info.isSymbolicLink()) return undefined
  }
  return path
}

/**
 * Capture candidate names before the Host can create a new installation.
 * @param profile - Desktop plugin profile.
 * @returns Real generation directories present at startup, including unfinished installs.
 */
export async function pluginGenerations(profile: string): Promise<string[]> {
  const root = await generationRoot(profile)
  if (root === undefined) return []
  const entries = await readdir(root, { withFileTypes: true })
  return entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && generationName.test(entry.name)).map(entry => entry.name)
}

/**
 * Compare exact versions without opening packages the next Host will never load.
 * @param profile - Desktop plugin profile with a verified generation.
 * @param runtime - Bundled DSH installation for this launch.
 * @returns Whether the installation supplies all generation packages at the same or a newer revision.
 */
export async function installationReplacesPlugins(profile: string, runtime: string): Promise<boolean> {
  const dependencies = businessGenerationDependencies(profile)
  for (const [name, version] of Object.entries(dependencies)) {
    if (!ZEROWALL_PROFILE_OVERRIDES.includes(name)) return false
    const path = join(runtime, 'node_modules', name, 'package.json')
    let bytes: string
    try { bytes = await readFile(path, 'utf8') }
    catch (error) { if (missing(error)) return false; throw error }
    const bundled: unknown = JSON.parse(bytes)
    if (typeof bundled !== 'object' || bundled === null || !('name' in bundled) || bundled.name !== name
      || !('version' in bundled) || typeof bundled.version !== 'string' || valid(bundled.version) === null) return false
    if (name === WINDOWS_COMPUTER_USE && RETIRED_WINDOWS_COMPUTER_USE_VERSIONS.includes(version)) continue
    if (valid(version) === null || gt(version, bundled.version)) return false
  }
  return true
}

async function managedDirectory(path: string, id: string): Promise<boolean> {
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false
  const files = await readdir(path, { withFileTypes: true })
  for (const file of files) {
    if (file.isFile() && managedFiles.has(file.name)) continue
    if (file.isDirectory() && !file.isSymbolicLink() && managedDirectories.has(file.name)) continue
    return false
  }
  if (!files.some(file => file.name === 'package.json')) return false
  const manifest: unknown = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('private' in manifest) || manifest.private !== true
    || !('name' in manifest) || (manifest.name !== 'zerowall-business-generation' && manifest.name !== 'dsh-profile-' + id)) return false
  if (files.some(file => file.name === 'cordis.patch.yml')) {
    const patch = await readFile(join(path, 'cordis.patch.yml'), 'utf8')
    if (patch.replace(/^\s*#.*$/gmu, '').trim() !== '[]') return false
  }
  return true
}

/** Keep the ownership marker until the last unlink so a subsequent launch can finish an interrupted removal. */
async function removeInstallation(path: string, root: boolean): Promise<void> {
  const files = await readdir(path, { withFileTypes: true })
  for (const file of files) {
    if (root && file.name === 'package.json') continue
    const child = join(path, file.name)
    if (file.isDirectory() && !file.isSymbolicLink()) await removeInstallation(child, false)
    else await unlink(child)
  }
  if (root) await unlink(join(path, 'package.json'))
  await rmdir(path)
}

/**
 * Remove only obsolete managed installs after Host and Client confirmation.
 * @param profile - Desktop plugin profile.
 * @param ids - Directories captured while the Host was stopped.
 * @returns Resolves when cleanup finishes. Locked files remain for the next launch.
 */
export async function prunePluginGenerations(profile: string, ids: readonly string[]): Promise<void> {
  if (!ids.length || await generationRoot(profile) === undefined) return
  const errors: unknown[] = []
  for (const id of ids) {
    const path = businessGenerationDir(profile, id)
    try {
      const state = readBusinessUpdateState(profile)
      if (state !== undefined && (state.phase !== 'verified' || id === state.active || id === state.previous || id === state.failed)) continue
      if (await managedDirectory(path, id)) await removeInstallation(path, true)
    } catch (error) {
      if (!missing(error)) errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Desktop could not remove obsolete plugin installations')
}

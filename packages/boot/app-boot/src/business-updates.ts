/** Immutable business package generations activated only while the Desktop Host is stopped. */
import { existsSync, readFileSync, writeFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs'
import { writeFileAtomicSync } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { RETIRED_DESKTOP_PLUGINS } from '@deepseek-ai/dsh-official-bundles'
import { join, relative, isAbsolute } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'

/** User-profile update journal; package contents live in immutable generation directories. */
export interface BusinessUpdateState {
  schemaVersion: 1
  active?: string
  previous?: string
  pending?: string
  failed?: string
  phase: 'prepared' | 'activating' | 'verified' | 'restored' | 'restore-failed'
}

/**
 * Resolve a validated generation id inside its profile.
 * @param profileDir - User-owned profile directory.
 * @param id - Generated UUID, never a filesystem path.
 * @returns Absolute generation directory.
 */
export function businessGenerationDir(profileDir: string, id: string): string {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id)) throw new Error('Invalid business update generation')
  return join(profileDir, '.business-updates', 'generations', id)
}

/**
 * Read and validate the durable activation journal; a damaged journal blocks startup.
 * @param profileDir - User-owned profile directory.
 * @returns Journal, or undefined before the first business update.
 */
export function readBusinessUpdateState(profileDir: string): BusinessUpdateState | undefined {
  const path = join(profileDir, '.business-updates', 'state.json')
  if (!existsSync(path)) return undefined
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof value !== 'object' || value === null || !('schemaVersion' in value) || value.schemaVersion !== 1
    || !('phase' in value) || !['prepared', 'activating', 'verified', 'restored', 'restore-failed'].includes(String(value.phase))) {
    throw new Error('Business update journal is damaged; repair the profile before starting')
  }
  for (const key of ['active', 'previous', 'pending', 'failed']) {
    const id: unknown = Reflect.get(value, key)
    if (id !== undefined) {
      if (typeof id !== 'string') throw new Error('Invalid business update journal')
      businessGenerationDir(profileDir, id)
    }
  }
  if ((value.phase === 'prepared') !== ('pending' in value && value.pending !== undefined)) throw new Error('Invalid pending business update')
  if (value.phase === 'activating' && !('active' in value && typeof value.active === 'string')) throw new Error('Invalid active business update')
  return value as BusinessUpdateState
}

/**
 * Atomically replace the activation journal after its immutable generation is complete.
 * @param profileDir - User-owned profile directory.
 * @param state - Validated transition owned by the updater or Desktop lifecycle.
 */
export function writeBusinessUpdateState(profileDir: string, state: BusinessUpdateState): void {
  const path = join(profileDir, '.business-updates', 'state.json')
  writeFileAtomicSync(path, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, dirMode: 0o700 })
}

interface PackageSource {
  id: string
  sha256: string
}

/** Each retained package points directly to the generation that installed it, even after several updates. */
function generationManifest(profileDir: string, id: string) {
  const value: unknown = JSON.parse(readFileSync(join(businessGenerationDir(profileDir, id), 'package.json'), 'utf8'))
  if (typeof value !== 'object' || value === null || !('dependencies' in value) || typeof value.dependencies !== 'object' || value.dependencies === null
    || Array.isArray(value.dependencies) || !Object.values(value.dependencies).every(version => typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version))) {
    throw new HarnessError('Active business update manifest is damaged', 'BUSINESS_MANIFEST_INVALID')
  }
  const sources = new Map<string, PackageSource>()
  if ('businessSources' in value) {
    const entries = value.businessSources
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw new HarnessError('Business package sources are damaged', 'BUSINESS_MANIFEST_INVALID')
    }
    for (const [name, source] of Object.entries(entries as Record<string, unknown>)) {
      if (!Object.hasOwn(value.dependencies, name) || !source || typeof source !== 'object' || !('id' in source)
        || typeof source.id !== 'string' || source.id === id || !('sha256' in source)
        || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(source.sha256)) {
        throw new HarnessError('Invalid business package source for ' + name, 'BUSINESS_MANIFEST_INVALID')
      }
      businessGenerationDir(profileDir, source.id)
      sources.set(name, { id: source.id, sha256: source.sha256 })
    }
  }
  // The sealed generation stays intact for verification and rollback. Only live packages can override the installation.
  const dependencies = value.dependencies as Record<string, string>
  const live = Object.fromEntries(Object.entries(dependencies).filter(([name]) => !RETIRED_DESKTOP_PLUGINS.has(name)))
  return { manifest: value, dependencies: live, sources }
}

/**
 * Read the active generation's exact npm dependencies without falling back on unreadable data.
 * @param profileDir - User-owned profile directory.
 * @returns Active exact dependencies excluding retired Desktop plugins, or an empty map for the bundled baseline.
 */
export function businessGenerationDependencies(profileDir: string): Record<string, string> {
  const active = readBusinessUpdateState(profileDir)?.active
  return active === undefined ? {} : generationManifest(profileDir, active).dependencies
}

/**
 * Find the sealed directory containing a selected plugin and its original dependencies.
 * @param profileDir - User-owned profile directory.
 * @param name - Allowed installation override.
 * @returns Owning generation directory and pinned version, or undefined for an unmodified plugin.
 */
export function businessPackageSource(profileDir: string, name: string): { directory: string; version: string } | undefined {
  const active = readBusinessUpdateState(profileDir)?.active
  if (active === undefined) return undefined
  const { dependencies, sources } = generationManifest(profileDir, active)
  const version = dependencies[name]
  if (!Object.hasOwn(dependencies, name) || version === undefined) return undefined
  return { directory: businessGenerationDir(profileDir, sources.get(name)?.id ?? active), version }
}

/**
 * Activate one prepared generation, or restore an interrupted activation, before spawning a Host.
 * @param profileDir - Profile whose Host has stopped.
 * @returns True when this startup must verify a candidate or a recovery.
 */
export function activateBusinessUpdate(profileDir: string): boolean {
  const state = readBusinessUpdateState(profileDir)
  if (state === undefined) return false
  if (state.phase === 'activating') {
    restoreBusinessUpdate(profileDir)
    return true
  }
  if (state.pending === undefined) {
    if (state.active !== undefined) verifyBusinessGeneration(profileDir, state.active)
    return state.phase === 'restored' || state.phase === 'restore-failed'
  }
  const { pending, active } = state
  writeBusinessUpdateState(profileDir, { schemaVersion: 1, active: pending, ...active === undefined ? {} : { previous: active }, phase: 'activating' })
  try { verifyBusinessGeneration(profileDir, pending) }
  catch (_error) {
    // Candidate bytes are untrusted; verify recovery before a Host can start.
    restoreBusinessUpdate(profileDir)
  }
  return true
}

/**
 * Restore the previous generation only after checking its files and all retained plugin sources.
 * @param profileDir - Profile whose failed Host has stopped.
 * @throws If the selection cannot be recovered. A failed integrity check is recorded before retry is blocked.
 */
export function restoreBusinessUpdate(profileDir: string): void {
  const state = readBusinessUpdateState(profileDir)
  if (state === undefined) throw new Error('Business update recovery has no journal')
  const restored: BusinessUpdateState = {
    schemaVersion: 1, ...state.previous === undefined ? {} : { active: state.previous },
    ...state.active === undefined ? {} : { failed: state.active }, phase: 'restored',
  }
  if (restored.active !== undefined) {
    try { verifyBusinessGeneration(profileDir, restored.active) }
    catch (cause) {
      writeBusinessUpdateState(profileDir, { ...restored, phase: 'restore-failed' })
      throw new HarnessError('Previous plugin files failed verification. Restore the bundled plugins before restarting.', 'BUSINESS_RESTORE_INVALID', { cause })
    }
  }
  writeBusinessUpdateState(profileDir, restored)
}

/**
 * Record the independently observed Host startup result, including failed recovery.
 * @param profileDir - User-owned profile directory.
 * @param healthy - Host is ready and every selected Client entry activated and mounted.
 */
export function confirmBusinessUpdate(profileDir: string, healthy: boolean): void {
  const state = readBusinessUpdateState(profileDir)
  if (state === undefined) return
  const phase = healthy ? (state.failed !== undefined ? 'restored' : 'verified') : 'restore-failed'
  if (state.phase !== phase) writeBusinessUpdateState(profileDir, { ...state, phase })
}

/**
 * Return to the installation after an explicit native recovery action, retaining the original journal as evidence.
 * @param profileDir - Profile whose Host has stopped and whose plugins the user chose to disable.
 */
export function resetBusinessUpdate(profileDir: string): void {
  const directory = join(profileDir, '.business-updates')
  const path = join(directory, 'state.json')
  if (!existsSync(path)) return
  writeFileSync(join(directory, `state-before-repair-${randomUUID()}.json`), readFileSync(path), { flag: 'wx', flush: true })
  writeBusinessUpdateState(profileDir, { schemaVersion: 1, phase: 'restored' })
}

/** Hash all generation files and contained symlinks; external links are refused. */
function generationDigest(directory: string): string {
  const root = realpathSync(directory)
  const hash = createHash('sha256')
  const walk = (path: string): void => {
    for (const name of readdirSync(path).sort()) {
      if (path === root && name === 'seal.json') continue
      const entry = join(path, name)
      const key = relative(root, entry).replaceAll('\\', '/')
      const stat = lstatSync(entry)
      if (stat.isSymbolicLink()) {
        const target = relative(root, realpathSync(entry))
        if (target === '..' || target.startsWith('..\\') || target.startsWith('../') || isAbsolute(target)) throw new Error('Business generation links outside its directory')
        hash.update(JSON.stringify(['link', key, target.replaceAll('\\', '/')]))
      } else if (stat.isDirectory()) walk(entry)
      else if (stat.isFile()) { hash.update(JSON.stringify(['file', key, stat.size])); hash.update(readFileSync(entry)) }
      else throw new Error('Business generation contains unsupported files')
    }
  }
  walk(root)
  return hash.digest('hex')
}

/**
 * Seal a completed candidate before it can be scheduled for activation.
 * @param profileDir - User profile owning the immutable candidate.
 * @param id - Generation UUID.
 * @param retainFrom - Active generation whose unchanged packages must survive the update. Omit for a fresh baseline.
 */
export function sealBusinessGeneration(profileDir: string, id: string, retainFrom?: string): void {
  const directory = businessGenerationDir(profileDir, id)
  if (existsSync(join(directory, 'seal.json'))) {
    throw new HarnessError('Business generation is already sealed', 'BUSINESS_GENERATION_SEALED')
  }
  const candidate = generationManifest(profileDir, id)
  if ('businessSources' in candidate.manifest) {
    throw new HarnessError('Unexpected business package sources in the candidate', 'BUSINESS_MANIFEST_INVALID')
  }
  if (retainFrom !== undefined) {
    const previous = generationManifest(profileDir, retainFrom)
    const sha256 = verifiedDigest(profileDir, retainFrom)
    // The previous version of the updated plugin must also remain usable for rollback.
    verifySources(profileDir, previous.sources)
    const sources = new Map<string, PackageSource>()
    for (const [name, version] of Object.entries(previous.dependencies)) {
      if (Object.hasOwn(candidate.dependencies, name)) continue
      sources.set(name, previous.sources.get(name) ?? { id: retainFrom, sha256 })
      candidate.dependencies[name] = version
    }
    if (sources.size) {
      const manifest = { ...candidate.manifest, dependencies: candidate.dependencies, businessSources: Object.fromEntries(sources) }
      writeFileAtomicSync(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
    }
  }
  writeFileSync(join(directory, 'seal.json'), JSON.stringify({ schemaVersion: 1, sha256: generationDigest(directory) }) + '\n', { flag: 'wx', flush: true })
}

/**
 * Refuse missing, modified, or externally linked candidate files before starting a Host.
 * @param profileDir - User profile owning the generation.
 * @param id - Generation UUID.
 */
export function verifyBusinessGeneration(profileDir: string, id: string): void {
  verifiedDigest(profileDir, id)
  verifySources(profileDir, generationManifest(profileDir, id).sources)
}

function verifySources(profileDir: string, sources: ReadonlyMap<string, PackageSource>): void {
  const digests = new Map<string, string>()
  for (const { id, sha256 } of sources.values()) {
    const actual = digests.get(id) ?? verifiedDigest(profileDir, id)
    if (actual !== sha256) throw new HarnessError('Retained plugin failed integrity verification', 'BUSINESS_SOURCE_INVALID')
    digests.set(id, actual)
  }
}

function verifiedDigest(profileDir: string, id: string): string {
  const directory = businessGenerationDir(profileDir, id)
  const seal: unknown = JSON.parse(readFileSync(join(directory, 'seal.json'), 'utf8'))
  if (typeof seal !== 'object' || seal === null || !('schemaVersion' in seal) || seal.schemaVersion !== 1
    || !('sha256' in seal) || seal.sha256 !== generationDigest(directory)) {
    throw new HarnessError('Business update files failed integrity verification', 'BUSINESS_SOURCE_INVALID')
  }
  return seal.sha256
}

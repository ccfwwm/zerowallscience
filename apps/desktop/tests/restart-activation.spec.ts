import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { businessGenerationDir, readBusinessUpdateState, sealBusinessGeneration, writeBusinessUpdateState } from '@deepseek-ai/dsh-app-boot'
import { DesktopRestartActivation } from '../src/restart-activation.ts'
import { readHostRuntimeState, writeHostRuntimeState } from '../src/host-runtime.ts'

const roots: string[] = []
function journalData(bytes: string): Record<string, unknown> { return JSON.parse(bytes) as Record<string, unknown> }
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function prepared() {
  const root = await mkdtemp(join(tmpdir(), 'restart-activation-')); roots.push(root)
  const profile = join(root, 'profile')
  const original = randomUUID()
  const candidate = randomUUID()
  for (const id of [original, candidate]) {
    const directory = businessGenerationDir(profile, id)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ dependencies: {} }))
    sealBusinessGeneration(profile, id)
  }
  writeBusinessUpdateState(profile, { schemaVersion: 1, phase: 'prepared', active: original, pending: candidate })
  await writeHostRuntimeState(root, { schemaVersion: 1, active: { version: '9.1.0', path: 'bundled', verifiedAt: new Date(0).toISOString() },
    pending: { version: '9.1.1', path: '9.1.1', phase: 'staged' } })
  return { root, profile, original, candidate, activation: new DesktopRestartActivation(root, profile) }
}

async function activateHost(root: string) {
  const state = (await readHostRuntimeState(root))!
  await writeHostRuntimeState(root, { ...state, previous: state.active,
    active: { version: '9.1.1', path: '9.1.1', verifiedAt: new Date().toISOString() },
    pending: { version: '9.1.1', path: '9.1.1', phase: 'activating' } })
}

it('restores both generations after a Host or renderer failure and retains evidence', async () => {
  const { root, profile, original, candidate, activation } = await prepared()
  await activation.begin()
  await activation.activateBusiness()
  await activateHost(root)
  expect(readBusinessUpdateState(profile)?.active).toBe(candidate)
  await activation.rollback('RENDERER_BOOT_FAILED')
  expect(readBusinessUpdateState(profile)).toMatchObject({ phase: 'restored', active: original, failed: candidate })
  expect(await readHostRuntimeState(root)).toMatchObject({ active: { path: 'bundled' }, lastFailure: { version: '9.1.1', code: 'RENDERER_BOOT_FAILED' } })
  expect((await readHostRuntimeState(root))?.pending).toBeUndefined()
  expect(journalData(await readFile(join(root, 'restart-transaction.json'), 'utf8')).phase).toBe('rolled-back')
})

it('recovers interruption between the two activation state writes', async () => {
  const { root, profile, original, activation } = await prepared()
  await activation.begin()
  await activation.activateBusiness()
  const restarted = new DesktopRestartActivation(root, profile)
  await restarted.begin()
  expect(restarted.pending).toBe(false)
  expect(readBusinessUpdateState(profile)?.active).toBe(original)
  expect(await readHostRuntimeState(root)).toMatchObject({ active: { path: 'bundled' }, lastFailure: { code: 'HOST_STARTUP_INTERRUPTED' } })
})

it('replays a durable commit decision when power fails between confirmation writes', async () => {
  const { root, profile, candidate, activation } = await prepared()
  await activation.begin()
  await activation.activateBusiness()
  await activateHost(root)
  const journal = journalData(await readFile(join(root, 'restart-transaction.json'), 'utf8'))
  const host = (await readHostRuntimeState(root))!
  const { pending: _pending, ...confirmedHost } = host
  journal.phase = 'confirming'
  journal.confirmed = { host: confirmedHost, business: { schemaVersion: 1, phase: 'verified', active: candidate } }
  await writeFile(join(root, 'restart-transaction.json'), JSON.stringify(journal))
  await writeHostRuntimeState(root, confirmedHost)
  const restarted = new DesktopRestartActivation(root, profile)
  await restarted.begin()
  expect(readBusinessUpdateState(profile)).toMatchObject({ phase: 'verified', active: candidate })
  expect(await readHostRuntimeState(root)).toMatchObject({ active: { version: '9.1.1' } })
  expect((await readHostRuntimeState(root))?.pending).toBeUndefined()
  expect(journalData(await readFile(join(root, 'restart-transaction.json'), 'utf8')).phase).toBe('confirmed')
})

it('commits only after renderer confirmation and rejects a bypassed Host candidate', async () => {
  const { root, profile, candidate, activation } = await prepared()
  await activation.begin()
  await activation.activateBusiness()
  expect(() => { activation.assertRuntime({ selection: { source: 'bundled', runtimeDir: root }, ignoredExternal: 'bad signature' }) }).toThrow('Host candidate')
  await activateHost(root)
  await activation.confirm()
  expect(activation.pending).toBe(false)
  expect(readBusinessUpdateState(profile)).toMatchObject({ active: candidate, phase: 'verified' })
  expect((await readHostRuntimeState(root))?.pending).toBeUndefined()
})

it('rejects a modified business candidate before any Host starts', async () => {
  const { profile, candidate, activation } = await prepared()
  await activation.begin()
  await writeFile(join(businessGenerationDir(profile, candidate), 'package.json'), 'modified')
  await expect(activation.activateBusiness()).rejects.toThrow('business candidate failed verification')
})

it('stops recovery when a state write cannot be persisted', async () => {
  const { root, activation } = await prepared()
  await activation.begin()
  await rm(join(root, 'state.json'))
  await mkdir(join(root, 'state.json'))
  await expect(activation.rollback('HOST_BOOT_FAILED')).rejects.toThrow()
  expect(journalData(await readFile(join(root, 'restart-transaction.json'), 'utf8')).phase).toBe('activating')
})

const feature = '@zerowall/dsh-plugin-skills'
const windows = '@zerowall/dsh-computer-use-win'

async function installed(version: string) {
  const root = await mkdtemp(join(tmpdir(), 'plugin-install-')); roots.push(root)
  const profile = join(root, 'profile')
  const runtime = join(root, 'runtime')
  for (const name of [feature, windows]) {
    const dir = join(runtime, 'node_modules', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version: '0.2.0' }))
  }
  const generation = async (sealed = true) => {
    const id = randomUUID()
    const dir = businessGenerationDir(profile, id)
    await mkdir(join(dir, 'node_modules'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true, name: 'zerowall-business-generation',
      dependencies: { [feature]: version, [windows]: '0.6.6' } }))
    await writeFile(join(dir, 'cordis.patch.yml'), '# Generated patch\n[]\n')
    if (sealed) sealBusinessGeneration(profile, id)
    return { id, dir }
  }
  const active = await generation()
  const previous = await generation()
  writeBusinessUpdateState(profile, { schemaVersion: 1, active: active.id, previous: previous.id, phase: 'verified' })
  return { root, profile, active, previous, runtime, generation, activation: new DesktopRestartActivation(root, profile, runtime) }
}

it('uses the installed upgrade without hashing redundant packages, then drops completed and abandoned copies', async () => {
  const { profile, active, previous, generation, activation } = await installed('0.1.8')
  const abandoned = await generation(false)
  await writeFile(join(active.dir, 'node_modules', 'unreadable.txt'), 'would invalidate the old seal')
  await activation.begin()
  await activation.activateBusiness()
  expect(readBusinessUpdateState(profile)).toEqual({ schemaVersion: 1, phase: 'verified' })
  expect(await readdir(join(profile, '.business-updates', 'generations'))).toHaveLength(3)
  await activation.confirm()
  await activation.prune()
  for (const old of [active, previous, abandoned]) await expect(readdir(old.dir)).rejects.toMatchObject({ code: 'ENOENT' })
  await activation.prune()
})

it('keeps newer independent versions, user files, links and installs created after launch', async () => {
  const { profile, root, active, previous, generation, activation } = await installed('0.3.0')
  const edited = await generation()
  await writeFile(join(edited.dir, 'cordis.patch.yml'), '- id: custom\n')
  const personal = await generation()
  await writeFile(join(personal.dir, 'notes.txt'), 'keep')
  const link = businessGenerationDir(profile, randomUUID())
  await symlink(personal.dir, link, 'junction')
  await symlink(personal.dir, join(previous.dir, 'node_modules', 'linked'), 'junction')
  const external = join(root, 'external')
  await mkdir(external)
  await writeFile(join(external, 'note'), 'keep')
  await symlink(external, join(previous.dir, 'node_modules', 'user-data'), 'junction')
  await activation.begin()
  await activation.activateBusiness()
  const incoming = await generation(false)
  await activation.confirm()
  await activation.prune()
  expect(readBusinessUpdateState(profile)).toEqual({ schemaVersion: 1, phase: 'verified', active: active.id })
  await expect(readdir(previous.dir)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const dir of [active.dir, incoming.dir, personal.dir, link, edited.dir]) expect(await readdir(dir)).toContain('package.json')
  expect(await readFile(join(external, 'note'), 'utf8')).toBe('keep')
})

it('keeps a pending replacement and the last usable copy until the renderer confirms it', async () => {
  const { profile, active, previous, activation } = await installed('0.3.0')
  writeBusinessUpdateState(profile, { schemaVersion: 1, phase: 'prepared', pending: active.id, active: previous.id })
  await activation.begin()
  await activation.activateBusiness()
  await activation.prune()
  expect(await readdir(previous.dir)).toContain('package.json')
  await activation.confirm()
  await activation.prune()
  await expect(readdir(previous.dir)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readdir(active.dir)).toContain('package.json')
})

it('rejects damaged files when even one independent plugin remains newer than the installation', async () => {
  const { active, activation } = await installed('0.3.0')
  await writeFile(join(active.dir, 'node_modules', 'changed'), 'unexpected')
  await activation.begin()
  await expect(activation.activateBusiness()).rejects.toThrow('integrity verification')
})

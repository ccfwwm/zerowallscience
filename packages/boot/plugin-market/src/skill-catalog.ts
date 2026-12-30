/** Bounded skill catalog downloads delegated to the application's existing importer. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import semver from 'semver'
import { z } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { httpsUrl, parseSkills, readObject } from './skill-catalog-io.ts'
import type { InstalledSkill, SkillChange, MarketSkill, MarketSkillCatalog, MarketSkillInstaller } from './skill-catalog-types.ts'

function skillName(skill: MarketSkill): string {
  const [name] = skill.names
  if (name === undefined) throw new Error('Missing skill name in the catalog')
  return name
}

/** One service-owned queue protects imports and their version receipts. */
export class SkillCatalog {
  private installer: MarketSkillInstaller | undefined
  private entries: MarketSkill[] = []
  private fetchedAt = ''
  private pending: Promise<unknown> = Promise.resolve()
  private readonly abort = new AbortController()
  private receipts = new Map<string, string>()
  private readonly ready: Promise<void>
  private receiptFailure: unknown
  private inventory: readonly (InstalledSkill | string)[] = []

  constructor(private readonly options: {
    url: string
    root: string
    timeoutMs: number
    maxCatalogBytes: number
    maxSkillBytes: number
  }, private readonly fetcher: typeof fetch = fetch) {
    httpsUrl.parse(options.url)
    this.ready = this.loadReceipts().catch((error: unknown) => { this.receiptFailure = error })
  }

  /**
   * Register the application importer for its owned lifetime.
   * @param installer - Application-owned import capability.
   * @returns Removal of this registration after pending imports settle.
   */
  register(installer: MarketSkillInstaller): () => Promise<void> {
    if (this.abort.signal.aborted) throw new Error('Skill catalog disposed')
    if (this.installer !== undefined) throw new Error('A skill importer is already registered')
    this.installer = installer
    return async () => { if (this.installer === installer) this.installer = undefined; await this.pending }
  }

  /**
   * Read the online catalog with current installation facts.
   * @param refresh - Fetch new metadata when true.
   * @returns Current listings with a retained failure diagnostic.
   */
  read(refresh: boolean): Promise<MarketSkillCatalog> {
    return this.enqueue(async () => {
      await this.ready
      if (this.receiptFailure !== undefined) return this.failed('catalog', this.receiptFailure)
      try {
        if (this.installer === undefined) return await this.snapshot()
        if (refresh || !this.fetchedAt) await this.refresh()
        return await this.snapshot()
      } catch (error) { return this.failed('catalog', error) }
    })
  }

  /**
   * Verify and import one selected archive.
   * @param id - Selected catalog id.
   * @param version - Confirmed exact version.
   * @returns Committed listing or actionable failure.
   */
  install(id: string, version: string): Promise<MarketSkillCatalog> {
    return this.change({ action: 'install', targets: [{ id, version }] })
  }

  /**
   * Recheck every selection before downloading. One archive commits as one import.
   * @param change - Confirmed versions, or one market import to withdraw.
   * @returns New inventory including earlier successful imports if a later archive failed.
   */
  change(change: SkillChange): Promise<MarketSkillCatalog> {
    return this.enqueue(async () => {
      await this.ready
      if (this.receiptFailure !== undefined) return this.failed('catalog', this.receiptFailure)
      const installer = this.installer
      if (installer === undefined || this.abort.signal.aborted) return this.failed('unavailable', 'The skill importer is unavailable.')
      try {
        if (change.action === 'install' || !this.fetchedAt) await this.refresh()
        this.inventory = await installer.installed()
      } catch (error) { return this.failed('catalog', error) }
      const entries = this.view().entries
      const changed = () => this.failed('changed', 'The listing or installed skill changed. Refresh and select the skill again.')
      if (change.action === 'remove') {
        const row = entries.find(item => item.id === change.target.id)
        if (!installer.remove || !row?.removable || row.installedVersion !== change.target.version
          || this.installer !== installer) return changed()
        try {
          await installer.remove(skillName(row), change.target.version)
          return await this.snapshot()
        } catch (error) { return this.failed('install', error) }
      }
      const byId = new Map(entries.map(row => [row.id, row]))
      const groups = new Map<string, MarketSkill[]>()
      if (!change.targets.length) return changed()
      for (const target of change.targets) {
        const skill = byId.get(target.id)
        if (!skill || skill.version !== target.version || skill.status === 'local' || skill.status === 'installed') return changed()
        byId.delete(target.id)
        const key = JSON.stringify([skill.url, skill.sha256, skill.bytes, skill.suite?.names ?? skill.names])
        const group = groups.get(key) ?? []
        group.push(skill)
        groups.set(key, group)
      }
      for (const group of groups.values()) {
        const failure = await this.importArchive(installer, group)
        if (failure) {
          try { this.inventory = await installer.installed() } catch (error) { return this.failed('partial', error) }
          return this.failed(failure.code, failure.diagnostic)
        }
      }
      try { return await this.snapshot() } catch (error) { return this.failed('partial', error) }
    })
  }

  private async importArchive(installer: MarketSkillInstaller, group: MarketSkill[]): Promise<MarketSkillCatalog['error']> {
    const [skill] = group
    if (!skill) return { code: 'changed', diagnostic: 'The selected archive is empty.' }
    const path = join(this.options.root, randomUUID() + '.zip')
    let importing = false
    try {
      const bytes = await readObject(skill.url, Math.min(skill.bytes, this.options.maxSkillBytes), this.signal(), this.fetcher)
      if (bytes.byteLength !== skill.bytes || createHash('sha256').update(bytes).digest('hex') !== skill.sha256) {
        return { code: 'integrity', diagnostic: 'Skill archive length or SHA-256 does not match the catalog.' }
      }
      await mkdir(this.options.root, { recursive: true })
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
      if (this.installer !== installer || this.abort.signal.aborted) return { code: 'unavailable', diagnostic: 'The skill importer was removed.' }
      importing = true
      await installer.install(path, skill.suite?.names ?? skill.names, group.map(row => ({
        id: row.id, name: skillName(row), version: row.version, source: row.source ?? row.url,
        instructionSha256: row.instructionSha256, notes: row.notes,
      })))
      const next = new Map(this.receipts)
      for (const row of group) next.set(row.id, row.version)
      await this.saveReceipts(next)
    } catch (error) {
      return { code: importing ? 'partial' : 'install', diagnostic: error instanceof Error ? error.message : String(error) }
    } finally { await rm(path, { force: true }) }
  }

  private async saveReceipts(next: Map<string, string>): Promise<void> {
    await writeFileAtomic(join(this.options.root, 'skills.json'), JSON.stringify(Object.fromEntries(next), null, 2) + '\n', { mode: 0o600 })
    this.receipts = next
  }

  /**
   * Abort owned downloads and wait for active imports.
   * @returns Completion after owned downloads and imports settle.
   */
  async dispose(): Promise<void> {
    this.abort.abort(new Error('Skill catalog disposed'))
    await this.pending
    await this.ready
  }

  private signal(): AbortSignal { return AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.options.timeoutMs)]) }
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(task)
    this.pending = operation.catch(() => undefined)
    return operation
  }
  private async refresh(): Promise<void> {
    const entries = parseSkills(await readObject(this.options.url, this.options.maxCatalogBytes, this.signal(), this.fetcher))
    this.entries = entries
    this.fetchedAt = new Date().toISOString()
  }
  private async snapshot(): Promise<MarketSkillCatalog> {
    this.inventory = await this.installer?.installed() ?? this.inventory
    const next = new Map(this.receipts)
    for (const row of this.view().entries) {
      if (row.removable && row.installedVersion && next.get(row.id) !== row.installedVersion) next.set(row.id, row.installedVersion)
    }
    if ([...next].some(([id, version]) => this.receipts.get(id) !== version)) await this.saveReceipts(next)
    return this.view()
  }
  private view(): MarketSkillCatalog {
    const installed = new Map<string, InstalledSkill>()
    for (const item of this.inventory) {
      if (typeof item === 'string') installed.set(item, { name: item, origin: 'market' })
      else installed.set(item.name, item)
    }
    return { available: this.installer !== undefined && !this.abort.signal.aborted, fetchedAt: this.fetchedAt,
      entries: this.entries.map((skill) => {
        const current = installed.get(skillName(skill))
        if (current?.origin === 'local') return { ...skill, status: 'local' }
        if (!current || current.origin === 'removed') {
          const previous = this.receipts.get(skill.id)
          return { ...skill, status: 'available', ...previous && { installedVersion: previous },
            ...current && { includeInUpdates: false } }
        }
        const managed = current.origin === 'market'
        const previous = this.receipts.get(skill.id) ?? (skill.suite && this.receipts.get(skill.suite.id))
        const version = current.version ?? (managed ? previous : undefined)
        const newer = version !== undefined && semver.valid(version) !== null && semver.gt(skill.version, version)
        return { ...skill, ...version && { installedVersion: version }, removable: managed && this.installer?.remove !== undefined,
          status: newer ? 'update' : 'installed' }
      }) }
  }
  private failed(code: NonNullable<MarketSkillCatalog['error']>['code'], error: unknown): MarketSkillCatalog {
    return { ...this.view(), error: { code, diagnostic: error instanceof Error ? error.message : String(error) } }
  }
  private async loadReceipts(): Promise<void> {
    try {
      const values = z.record(z.string(), z.string().refine(value => semver.valid(value) !== null)).parse(JSON.parse(await readFile(join(this.options.root, 'skills.json'), 'utf8')))
      for (const [id, version] of Object.entries(values)) this.receipts.set(id, version)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
  }
}

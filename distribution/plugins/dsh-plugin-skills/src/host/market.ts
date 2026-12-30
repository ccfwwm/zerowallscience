/** Host-only market imports. The browser import API cannot claim a managed origin. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { prepareImport, publishImport, skillHash } from './importer.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const legacy = z.object({ version: z.string(), hash: digest })
/** Stored separately from manual imports and user activation preferences. */
export const marketRelease = legacy.extend({
  instructionSha256: digest.optional(), notes: z.record(z.string(), z.string()).optional(),
})
/** Selected releases in an archive authenticated by the market. */
export interface Selection {
  name: string
  version: string
  source: string
  instructionSha256?: string
  notes?: Record<string, string>
}
/** Only downloads made by the previous installer and matching a known release are eligible. */
export async function recognizeLegacy(home: string, resources: string, rows: {
  path: string; name: string; root: string; source: string; cwd?: string; market?: z.infer<typeof marketRelease>
}[]): Promise<void> {
  const directory = join(home, 'zerowall-online-catalog')
  const old = rows.filter(row => !row.cwd && !row.market && dirname(row.source) === directory
    && /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.zip$/iu.test(row.source)
    && row.path === join(row.root, row.name, 'SKILL.md'))
  if (!old.length) return
  const known = z.record(z.string(), legacy).parse(JSON.parse(await readFile(join(resources, 'legacy-market.json'), 'utf8')))
  for (const row of old) {
    const release = known[row.name]
    if (release && await skillHash(dirname(row.path)) === release.hash) row.market = release
  }
}

/**
 * Validate a verified ZIP's selected members and publish their intact relative resources together.
 * @param root - Owned management directory.
 * @param path - Verified temporary ZIP.
 * @param names - All names published in the archive.
 * @param releases - Members selected by the user.
 * @returns Committed files ready for the management state transaction.
 */
export async function importMarket(root: string, path: string, names: readonly string[], releases: readonly Selection[]) {
  const selected = new Map(releases.map(row => [row.name, row]))
  const staged = await prepareImport(path, join(root, 'staging'), new Set(), { names, selected: new Set(selected.keys()) })
  try {
    if (staged.preview.skills.length !== selected.size) throw new Error('The skill archive differs from the selected catalog entry.')
    const imports = []
    for (const row of staged.preview.skills) {
      const release = selected.get(row.name)
      if (!release || !names.includes(row.name) || (names.length > 1 && row.relativePath !== row.name + '/SKILL.md')) {
        throw new Error('The skill archive names differ from the selected catalog entry.')
      }
      const instruction = join(staged.root, row.relativePath)
      const instructionSha256 = createHash('sha256').update(await readFile(instruction)).digest('hex')
      if (release.instructionSha256 && release.instructionSha256 !== instructionSha256) {
        throw new Error('The selected skill instruction differs from the published checksum.')
      }
      const hash = await skillHash(dirname(instruction))
      imports.push({ id: randomUUID(), name: row.name, description: row.description, source: release.source,
        relativePath: row.relativePath, market: { hash, version: release.version, instructionSha256, notes: release.notes } })
    }
    const installed = await publishImport(staged, join(root, 'imports'))
    return imports.map(({ relativePath, ...row }) => ({ ...row, root: installed, path: join(installed, relativePath) }))
  } finally {
    await rm(staged.directory, { recursive: true, force: true })
  }
}

/** Trusted, in-process interface implemented by the manager for Desktop. */
export interface MarketAccess {
  installed(): Promise<{ name: string; origin: 'market' | 'bundled' | 'local' | 'removed'; version?: string }[]>
  install(path: string, names: readonly string[], releases: readonly Selection[]): Promise<void>
  remove(name: string, version: string): Promise<void>
}

/** Bounded remote catalog reads; invalid replacements never replace the last valid listings. */
import { z } from 'zod'
import semver from 'semver'
import type { MarketSkill } from './skill-catalog-types.ts'

const localized = z.record(z.string(), z.string()).refine(value => Boolean(value.en))
/** Public HTTPS URL without credentials, redirect handling, or a fragment. */
export const httpsUrl = z.url({ protocol: /^https$/u }).refine((value) => {
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash
})
const name = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
const version = z.string().refine(value => semver.valid(value) === value)
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const archive = z.object({ url: httpsUrl, bytes: z.number().int().positive(), sha256: digest })
const release = z.object({
  version, title: localized, description: localized, source: z.string().min(1).optional(),
  releaseNotes: localized.optional(), publishedAt: z.iso.datetime({ offset: true }).optional(),
  notes: localized.optional(), instructionSha256: digest.optional(), includeInUpdates: z.boolean().optional(),
})
/** Version 1 keeps the original suite ZIP for older clients. Members may publish a separate ZIP. */
export const skillCatalogSchema = z.object({ schemaVersion: z.literal(1), skills: z.array(archive.extend({
  ...release.shape, id: name, names: z.array(name).min(1),
  members: z.array(release.extend({ name, archive: archive.optional() })).optional(),
})) }).superRefine((value, context) => {
  const ids = new Set(value.skills.map(row => row.id))
  if (ids.size !== value.skills.length) context.addIssue({ code: 'custom', message: 'Repeated skill id' })
  const names = value.skills.flatMap(row => row.names)
  if (new Set(names).size !== names.length) context.addIssue({ code: 'custom', message: 'Skill names overlap across entries' })
  for (const row of value.skills) {
    if (row.names.length > 1 && row.names.some(member => ids.has(member))) {
      context.addIssue({ code: 'custom', message: 'Suite member conflicts with a catalog id' })
    }
    if (row.members === undefined) continue
    const members = new Set(row.members.map(member => member.name))
    if (row.names.length < 2 || members.size !== row.members.length || row.names.length !== members.size
      || row.names.some(member => !members.has(member))) {
      context.addIssue({ code: 'custom', message: 'Suite members must match the archive names exactly' })
    }
  }
})

/**
 * Read one public object without redirects or unbounded buffering.
 * @param url - Configured catalog URL or a catalog-declared skill URL.
 * @param limit - Maximum accepted bytes.
 * @param signal - Owning operation's lifetime and deadline.
 * @param fetcher - Transport; tests supply an instance-local fixture.
 * @returns Complete bytes after enforcing the budget.
 */
export async function readObject(url: string, limit: number, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const response = await fetcher(url, { signal, redirect: 'error', cache: 'no-store' })
  if (!response.ok || response.body === null) { await response.body?.cancel(); throw new Error(`Catalog object HTTP ${response.status}`) }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) { await reader.cancel(); throw new Error('Catalog object exceeds its size limit') }
      chunks.push(chunk.value)
    }
  } finally { reader.releaseLock() }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength }
  return result
}

/**
 * Parse a complete catalog as strict UTF-8 JSON.
 * @param bytes - Complete JSON document.
 * @returns Validated skill entries.
 */
export function parseSkills(bytes: Uint8Array): MarketSkill[] {
  const rows = skillCatalogSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))).skills
  return rows.flatMap<MarketSkill>(({ members, ...row }) => {
    if (row.names.length === 1) return [{ ...row, notes: row.notes ?? row.releaseNotes }]
    const details = new Map(members?.map(member => [member.name, member]))
    return row.names.map((member) => {
      const metadata = details.get(member)
      const shared = metadata?.archive === undefined
      const { url, sha256, bytes } = metadata?.archive ?? row
      return {
        id: member, names: [member], version: metadata?.version ?? row.version, url, sha256, bytes,
        title: metadata?.title ?? { en: member }, description: metadata?.description ?? row.description,
        includeInUpdates: metadata?.includeInUpdates ?? row.includeInUpdates,
        source: metadata?.source ?? row.source, notes: metadata?.notes ?? metadata?.releaseNotes ?? row.notes ?? row.releaseNotes,
        publishedAt: metadata?.publishedAt ?? row.publishedAt,
        instructionSha256: metadata?.instructionSha256,
        suite: { id: row.id, title: row.title, names: shared ? row.names : [member] },
      }
    })
  })
}

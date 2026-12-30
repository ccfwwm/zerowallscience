/** Generate the packaged index and the optional member records of a schema-1 suite. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { unzipSync } from 'fflate'

const hash = data => createHash('sha256').update(data).digest('hex')
const initial = { en: 'Included with ZeroWall Science.', zh: '随 ZeroWall Science 预装' }

/** Preserve release decisions across re-curation, and derive invocation controls from shipped instructions. */
export async function indexReleases(root, rows, previous) {
  const versions = new Map(previous.map(row => [row.name, row]))
  for (const row of rows) {
    const prior = versions.get(row.name)
    const data = await readFile(join(root, row.path))
    const meta = parse(/^---\r?\n([\s\S]*?)\r?\n---/u.exec(data.toString('utf8'))[1])
    if (meta.name !== row.name) throw new Error('Unexpected packaged name: ' + row.name)
    for (const key of ['disable-model-invocation', 'user-invocable']) {
      if (meta[key] !== undefined && typeof meta[key] !== 'boolean') throw new Error('Invalid invocation control for ' + row.name)
    }
    row.sha256 = hash(data)
    row.version = prior?.version ?? row.version ?? '0.1.0'
    row.notes = prior?.notes ?? row.notes ?? initial
    row.invocation = { modelInvocable: meta['disable-model-invocation'] !== true, userInvocable: meta['user-invocable'] !== false }
  }
}

/** Attach only the authentic legacy member fingerprints needed to identify older unmodified imports. */
export function legacyMembers(bytes) {
  const files = unzipSync(bytes)
  const members = {}
  for (const path of Object.keys(files).filter(key => key.endsWith('/SKILL.md'))) {
    const [name] = path.split('/')
    const prefix = name + '/'
    const paths = Object.keys(files).filter(key => key.startsWith(prefix) && !key.endsWith('/')).sort()
    members[name] = hash(JSON.stringify(paths.map(key => [key.slice(prefix.length), hash(files[key])])))
  }
  return members
}

/** Older clients ignore members and continue to install the original complete archive. */
export function suiteMembers(suite, catalog) {
  const existing = new Map(suite.members?.map(member => [member.name, member]))
  const index = new Map(catalog.map(row => [row.name, row]))
  return suite.names.map(name => {
    const current = existing.get(name)
    if (current?.archive) return current
    const row = index.get(name)
    if (!row) throw new Error('Missing bundled skill ' + name)
    return { name, version: row.version, title: { en: name }, description: { en: row.description.trim() },
      source: row.source, instructionSha256: row.sha256, notes: row.notes }
  })
}

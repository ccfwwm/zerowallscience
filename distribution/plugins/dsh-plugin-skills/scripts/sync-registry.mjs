/** Regenerate the registry for a build or check its committed source before type checking. */
import { readFile, writeFile } from 'node:fs/promises'
const source = new URL('../../../../packages/skill/skill/src/index.ts', import.meta.url)
const target = new URL('../src/host/registry.ts', import.meta.url)
const registry = (await readFile(source, 'utf8'))
  .replace(/  interface Context \{\r?\n    skills: SkillRegistry\r?\n  \}\r?\n\r?\n/u, '')
  .replaceAll("'./error.ts'", "'@deepseek-ai/dsh-skill'")
const generated = '// Generated from the workspace DSH skill registry; retain THIRD-PARTY-LICENSES/DSH-MIT.txt.\n' + registry
if (process.argv.includes('--check')) {
  const current = await readFile(target, 'utf8')
  if (current.replaceAll('\r\n', '\n') !== generated.replaceAll('\r\n', '\n')) {
    throw new Error('Skills registry is out of date. Run node scripts/sync-registry.mjs in the Skills plugin.')
  }
} else {
  await writeFile(target, generated)
}

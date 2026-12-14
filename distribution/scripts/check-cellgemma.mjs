/** Check the files that the installed Host loads, including the marketplace skill revision. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const digest = data => createHash('sha256').update(data).digest('hex')
const json = async file => JSON.parse(await readFile(file, 'utf8'))

/**
 * Reject a mixed desktop or isolated plugin install before publishing its artifacts.
 * @param skills - Installed skills package directory.
 * @param mcp - Installed MCP package directory.
 * @returns The skill revision and digest verified on disk.
 */
export async function checkCellGemma(skills, mcp) {
  const name = 'zerowall-cellgemma'
  const market = (await json('market/catalog/skills.json')).skills.filter(row => row.id === name)
  const catalog = (await json(join(skills, 'resources/catalog.json'))).filter(row => row.name === name)
  if (market.length !== 1 || catalog.length !== 1 || catalog[0].path !== 'skills/' + name + '/SKILL.md') {
    throw new Error('Missing or ambiguous CellGemma skill')
  }
  const { version, sha256, bytes } = market[0]
  const archive = await readFile(join('market/catalog', name, version + '.zip'))
  if (archive.length !== bytes || digest(archive) !== sha256) throw new Error('CellGemma marketplace archive mismatch')
  const path = join('resources', catalog[0].path)
  const installed = await readFile(join(skills, path))
  const source = await readFile(join('distribution/plugins/dsh-plugin-skills', path))
  if (!installed.equals(source) || digest(installed) !== catalog[0].sha256
    || !installed.toString('utf8').split(/\r?\n/u).includes('  version: "' + version + '"')) {
    throw new Error('Stale or inconsistent installed CellGemma instructions')
  }
  const host = await readFile(join(mcp, 'lib/index.js'), 'utf8')
  for (const marker of ['start_only_if_execution_requested', 'Raw MCP lacks billing identity', 'acknowledgement_required']) {
    if (!host.includes(marker)) throw new Error('Installed MCP lacks managed CellGemma support for ' + marker)
  }
  const result = { version, sha256: digest(installed) }
  console.log('Verified installed CellGemma and managed MCP', result.version, result.sha256)
  return result
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { stageSkill } from './build-skill-release.mjs'
import { legacyMembers, suiteMembers } from '../plugins/dsh-plugin-skills/scripts/releases.mjs'

const market = new URL('../../market/catalog/', import.meta.url)
const catalog = JSON.parse(await readFile(new URL('skills.json', market), 'utf8'))
const suite = catalog.skills.find(row => row.id === 'science-research')
const resources = new URL('../plugins/dsh-plugin-skills/resources/', import.meta.url)
const name = 'science-literature-search-arxiv'

test('the suite has one independent release per bundled skill and fixed legacy directory digests', async () => {
  const bundled = JSON.parse(await readFile(new URL('catalog.json', resources), 'utf8'))
  assert.deepEqual(suiteMembers(suite, bundled), suite.members)
  const legacy = JSON.parse(await readFile(new URL('legacy-market.json', resources), 'utf8'))
  const digest = legacyMembers(await readFile(new URL('science-research/1.0.0.zip', market)))
  for (const [key, hash] of Object.entries(digest)) assert.deepEqual(legacy[key], { version: '1.0.0', hash })
})

test('staging one arXiv release leaves the original suite ZIP and every other member unchanged', async t => {
  const output = await mkdtemp(join(tmpdir(), 'skill-release-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  const notes = { en: 'Update literature search.', zh: '更新文献检索' }
  await assert.rejects(stageSkill(name, '1.0.0', notes, output), /newer/)
  const prepared = await stageSkill(name, '1.0.1', notes, output)
  const result = prepared.catalog.skills.find(row => row.id === suite.id)
  const unchanged = row => ({ ...row, members: row.members.filter(member => member.name !== name) })
  assert.deepEqual(unchanged(result), unchanged(suite))
  const member = result.members.find(row => row.name === name)
  assert.equal(member.version, '1.0.1')
  assert.deepEqual(member.notes, notes)
  const zip = await readFile(prepared.path)
  assert.equal(createHash('sha256').update(zip).digest('hex'), member.archive.sha256)
  const files = unzipSync(zip)
  assert.deepEqual(Object.keys(files).filter(key => key.endsWith('/SKILL.md')), [name + '/SKILL.md'])
  for (const path of ['credentials.md', 'runtime.md', 'licenses/LICENSE']) assert.ok(files[path])
  await assert.rejects(stageSkill(name, '1.0.1', notes, output), { code: 'EEXIST' })
})

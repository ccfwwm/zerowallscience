import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

const resources = join(import.meta.dirname, '..', 'resources')

describe('curated source snapshots', () => {
  it('ships the same CellGemma instructions as the current marketplace ZIP', async () => {
    const market = join(import.meta.dirname, '../../../../market/catalog')
    const name = 'zerowall-cellgemma'
    const index = JSON.parse(await readFile(join(market, 'skills.json'), 'utf8')) as { skills: { id: string; version: string }[] }
    const row = index.skills.find(skill => skill.id === name)!
    const releases = (await readdir(join(market, name))).filter(file => /^\d+\.\d+\.\d+\.zip$/u.test(file))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    expect(row.version + '.zip').toBe(releases.at(-1))
    const archive = unzipSync(await readFile(join(market, name, row.version + '.zip')))
    const bundled = await readFile(join(resources, 'skills', name, 'SKILL.md'))
    expect(bundled.equals(archive[name + '/SKILL.md']!)).toBe(true)
  })

  it('ships all forty science skills and defers report dependencies until execution', async () => {
    const catalog = JSON.parse(await readFile(join(resources, 'catalog.json'), 'utf8')) as { name: string; topic: string; core: boolean; requirements: string[] }[]
    expect(catalog.filter(row => row.topic === 'science-research')).toHaveLength(40)
    expect(catalog.find(row => row.name === 'research-integrity')).toMatchObject({ core: true, requirements: [] })
    const declarations = await readFile(join(resources, 'capabilities.json'), 'utf8')
    expect(JSON.parse(declarations)['skill-integrity-report']).toEqual(['python-docx==1.2.0', 'Pillow'])
    expect(JSON.parse(await readFile(new URL('../../dsh-plugin-python/resources/runtime/skill-capabilities.json', import.meta.url), 'utf8'))).toEqual(JSON.parse(declarations))
  })

  it('binds each catalog entry to its shipped instruction bytes', async () => {
    const catalog = JSON.parse(await readFile(join(resources, 'catalog.json'), 'utf8')) as { name: string; path: string; sha256: string }[]
    for (const row of catalog) {
      const content = await readFile(join(resources, row.path))
      expect(createHash('sha256').update(content).digest('hex'), row.name).toBe(row.sha256)
    }
  })

  it('freezes the FAERSKit skill at v9 with one audited bundled source', async () => {
    const catalog = JSON.parse(await readFile(join(resources, 'catalog.json'), 'utf8')) as { name: string; revision?: string; sha256?: string }[]
    const audit = JSON.parse(await readFile(join(resources, 'audit.json'), 'utf8')) as { name: string; revision?: string; sha256?: string }[]
    const skill = catalog.filter(row => row.name === 'zerowall-faerskit')
    const audited = audit.filter(row => row.name === 'zerowall-faerskit')
    expect(skill).toHaveLength(1)
    expect(audited).toHaveLength(1)
    expect(skill[0]).toMatchObject({ revision: 'v9', sha256: audited[0]!.sha256 })
    expect(audited[0]).toMatchObject({ revision: 'v9', sha256: skill[0]!.sha256 })
  })

  it('contains all Nature and BioNeMo skills with source hashes and explicit runtime metadata', async () => {
    const catalog = JSON.parse(await readFile(join(resources, 'catalog.json'), 'utf8')) as { name: string; source?: string; sha256?: string; runtime?: Record<string, boolean> }[]
    expect(catalog.filter(row => row.source === 'nature')).toHaveLength(23)
    expect(catalog.filter(row => row.source === 'bionemo')).toHaveLength(47)
    expect(catalog.find(row => row.name === 'research-integrity')).toBeDefined()
    expect(catalog.filter(row => row.source === 'bionemo').every(row => row.sha256 && row.runtime)).toBe(true)
    expect(JSON.parse(await readFile(join(resources, 'sources.json'), 'utf8'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'nature', sha256: expect.any(String) }),
      expect.objectContaining({ id: 'bionemo', sha256: expect.any(String) }),
    ]))
    expect((await readFile(join(resources, 'THIRD-PARTY-LICENSES'), 'utf8')).length).toBeGreaterThan(1000)
  })
})

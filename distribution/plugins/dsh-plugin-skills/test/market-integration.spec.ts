/** Built-in market and existing Skills importer composed by the real Loader. */
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { Service, type Context } from '@deepseek-ai/cordis'
import { boot } from '@deepseek-ai/dsh-app-boot'
import PluginMarket from '@deepseek-ai/dsh-plugin-market'
import SkillRegistry from '../src/host/registry.ts'
import { SkillsManagement } from '../src/host/index.ts'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installMarketSkills } from '../../../../apps/desktop-host/src/market-skills.ts'

class Manager extends Service {
  constructor(ctx: Context) { super(ctx, 'pluginManager') }
}

it('imports through the existing manager, retains disabled skills, and survives a restart without another catalog plugin', async () => {
  const home = await mkdtemp(join(tmpdir(), 'desktop-market-skills-'))
  let ctx: Awaited<ReturnType<typeof boot>> | undefined
  onTestFinished(async () => {
    try { await ctx?.fiber.dispose() } finally {
      vi.unstubAllGlobals()
      await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  })
  const resources = join(home, 'resources')
  const receipts = join(home, 'zerowall-online-catalog')
  await mkdir(resources)
  await writeFile(join(resources, 'catalog.json'), '[]')
  const archive = zipSync({ 'workflow/SKILL.md': strToU8('---\nname: workflow\ndescription: Workflow\n---\nRead the project.\n') })
  const row = { id: 'workflow', version: '1.0.0', includeInUpdates: true, title: { en: 'Workflow' }, description: { en: 'Workflow' },
    url: 'https://catalog.test/workflow.zip', bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), names: ['workflow'] }
  const fetcher: typeof fetch = async input => {
    if ((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url) === 'https://catalog.test/skills.json') return Response.json({ schemaVersion: 1, skills: [row] })
    if ((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url) === row.url) return new Response(new Uint8Array(archive).buffer)
    throw new Error('Unexpected fixture URL')
  }
  vi.stubGlobal('fetch', fetcher)
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:registry',
    '- name: cordis:skills', `  config: ${JSON.stringify({ home, resources })}`,
    '- name: cordis:manager',
    '- name: cordis:market', `  config: ${JSON.stringify({ detailCacheDir: join(home, 'cache'), skillIndexUrl: 'https://catalog.test/skills.json', skillReceiptDir: receipts })}`,
  ].join('\n') + '\n')
  const start = async () => {
    const root = await boot('test', config, [], scope => {
      Object.assign(scope.loader.builtins, { registry: SkillRegistry, skills: SkillsManagement, manager: Manager, market: PluginMarket })
    })
    installMarketSkills(root)
    await vi.waitFor(() => { expect(root.pluginMarket).toBeDefined() })
    return root
  }
  ctx = await start()
  expect((await ctx.pluginMarket.readSkills(true)).entries[0]).toMatchObject({ status: 'available', includeInUpdates: true })
  expect((await ctx.pluginMarket.installSkill(row.id, row.version)).error).toBeUndefined()
  expect((await ctx.zerowallSkills.request({ action: 'list' })).entries).toContainEqual(expect.objectContaining({ name: 'workflow', enabled: true }))
  await ctx.zerowallSkills.request({ action: 'set-enabled', name: 'workflow', enabled: false, scope: 'global' })
  row.version = '1.0.1'
  expect((await ctx.pluginMarket.readSkills(true)).entries[0]?.status).toBe('update')
  expect((await ctx.pluginMarket.installSkill(row.id, row.version)).error).toBeUndefined()
  expect((await ctx.zerowallSkills.request({ action: 'list' })).entries).toContainEqual(expect.objectContaining({ name: 'workflow', enabled: false }))
  await ctx.fiber.dispose()
  ctx = await start()
  expect((await ctx.pluginMarket.readSkills(true)).entries[0]).toMatchObject({ installedVersion: '1.0.1', status: 'installed' })
  expect(JSON.parse(await readFile(join(receipts, 'skills.json'), 'utf8'))).toEqual({ workflow: '1.0.1' })
  expect(ctx.get('zerowallOnlineCatalog')).toBeUndefined()
})

it('updates only arXiv from the shipped suite, protects edits and keeps workspace overrides and the other 39 releases', async () => {
  const home = await mkdtemp(join(tmpdir(), 'arxiv-skill-update-'))
  let ctx: Awaited<ReturnType<typeof boot>> | undefined
  onTestFinished(async () => {
    try { await ctx?.fiber.dispose() } finally {
      vi.unstubAllGlobals()
      await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  })
  const resources = join(import.meta.dirname, '../resources')
  const index = join(import.meta.dirname, '../../../../market/catalog')
  const catalog = JSON.parse(await readFile(join(index, 'skills.json'), 'utf8'))
  const suite = catalog.skills.find((row: { id: string }) => row.id === 'science-research')
  const archive = await readFile(join(index, suite.id, suite.version + '.zip'))
  const name = 'science-literature-search-arxiv'
  const release = suite.members.find((row: { name: string }) => row.name === name)
  release.version = '1.0.1'
  let downloads = 0
  const fetcher: typeof fetch = async input => {
    if (input === 'https://catalog.test/skills.json') return Response.json(catalog)
    if (input === suite.url) { downloads++; return new Response(archive) }
    throw new Error('Unexpected URL')
  }
  vi.stubGlobal('fetch', fetcher)
  const receipts = join(home, 'zerowall-online-catalog')
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:registry',
    '- name: cordis:skills', '  config: ' + JSON.stringify({ home, resources }),
    '- name: cordis:manager',
    '- name: cordis:market', '  config: ' + JSON.stringify({ detailCacheDir: join(home, 'cache'), skillIndexUrl: 'https://catalog.test/skills.json', skillReceiptDir: receipts }),
  ].join('\n') + '\n')
  ctx = await boot('test', config, [], scope => {
    Object.assign(scope.loader.builtins, { registry: SkillRegistry, skills: SkillsManagement, manager: Manager, market: PluginMarket })
  })
  installMarketSkills(ctx)
  const service = ctx.zerowallSkills
  const cwd = join(home, 'workspace')
  await service.request({ action: 'set-enabled', name, enabled: false })
  await service.request({ action: 'set-enabled', name, enabled: true, scope: 'workspace', cwd })
  await service.request({ action: 'set-enabled', name: 'science-uv', enabled: false })
  const others = async () => (await service.request({ action: 'list' })).entries!.filter(row => row.topic === 'science-research' && row.name !== name)
  const before = await others()
  expect(before).toHaveLength(39)
  const listing = await ctx.pluginMarket.readSkills(true)
  expect(listing.entries.filter(row => row.status === 'update').map(row => row.id)).toEqual([name])
  const result = await ctx.pluginMarket.installSkill(name, release.version)
  expect(result.error).toBeUndefined()
  expect(downloads).toBe(1)
  expect(await others()).toEqual(before)
  const installed = (await service.request({ action: 'list' })).entries!.find(row => row.name === name && row.effective)!
  expect(installed).toMatchObject({ version: '1.0.1', enabled: false, removable: true })
  expect((await service.request({ action: 'list', cwd })).entries).toContainEqual(expect.objectContaining({ name, enabled: true, effective: true }))
  const path = installed.path!
  expect(await readFile(join(path, '../../runtime.md'), 'utf8')).toContain('Managed science runtime')
  await expect(readFile(join(path, '../../science-uv/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(JSON.parse(await readFile(join(receipts, 'skills.json'), 'utf8'))).toEqual({ [name]: '1.0.1' })
  const changed = join(path, '../custom.txt')
  await writeFile(changed, 'user changes')
  release.version = '1.0.2'
  expect((await ctx.pluginMarket.installSkill(name, release.version)).error).toBeDefined()
  expect(await readFile(changed, 'utf8')).toBe('user changes')
  expect((await ctx.pluginMarket.changeSkills({ action: 'remove', target: { id: name, version: '1.0.1' } })).error).toBeDefined()
  await rm(changed)
  const removed = await ctx.pluginMarket.changeSkills({ action: 'remove', target: { id: name, version: '1.0.1' } })
  expect(removed.entries.find(row => row.id === name)).toMatchObject({ installedVersion: '1.0.0', status: 'update', removable: false })
  expect((await service.request({ action: 'list' })).entries).toContainEqual(expect.objectContaining({ name, effective: true, enabled: false, bundled: true }))
  expect(await others()).toEqual(before)
})

import { expect, it, vi } from 'vitest'
import { createSkillCatalogController, pendingSkillReleases } from '../src/client/skill-catalog-store.ts'
import type { MarketSkillCatalog } from '@deepseek-ai/dsh-plugin-market/types'

const snapshot: MarketSkillCatalog = { available: true, fetchedAt: '2026-11-15', entries: [{
  id: 'example', version: '1.1.0', installedVersion: '1.0.0', status: 'update', title: { en: 'Example' }, description: { en: '' },
  url: 'https://catalog.test/example.zip', bytes: 1, sha256: 'a'.repeat(64), names: ['example'],
}] }

it('stops on a failed update and retains rows and diagnostics', async () => {
  const install = vi.fn(async () => ({ ...snapshot, error: { code: 'partial' as const, diagnostic: 'Inspect Skills' } }))
  const controller = createSkillCatalogController({ read: async () => snapshot, change: install })
  expect(await controller.read()).toBe(true)
  expect(await controller.update()).toBe(false)
  expect(install).toHaveBeenCalledWith({ action: 'install', targets: [{ id: 'example', version: '1.1.0' }] })
  expect(controller.store.getSnapshot().catalog).toMatchObject({ entries: snapshot.entries, error: { code: 'partial' } })
  expect(controller.store.getSnapshot().busy).toBe(false)
  controller.dispose()
})

it('applies a marked first release and an installed update in one operation', async () => {
  const base = snapshot.entries[0]!
  const added = { ...base, id: 'new', version: '1.0.0', status: 'available' as const, includeInUpdates: true }
  delete added.installedVersion
  const catalog = { ...snapshot, entries: [added, base, { ...added, id: 'optional', includeInUpdates: false },
    { ...added, id: 'removed', installedVersion: '1.0.0' }] }
  const install = vi.fn(async () => catalog)
  const controller = createSkillCatalogController({ read: async () => catalog, change: install })
  expect(await controller.read()).toBe(true)
  expect(install).not.toHaveBeenCalled()
  expect(pendingSkillReleases(catalog).map(row => row.id)).toEqual(['new', 'example'])
  expect(await controller.update()).toBe(true)
  expect(install.mock.calls).toEqual([[{ action: 'install', targets: [{ id: 'new', version: '1.0.0' }, { id: 'example', version: '1.1.0' }] }]])
  controller.dispose()
})

it('joins duplicate clicks and ignores results after disposal', async () => {
  const pending = Promise.withResolvers<MarketSkillCatalog>()
  const controller = createSkillCatalogController({ read: () => pending.promise, change: vi.fn() })
  const first = controller.read()
  expect(controller.read()).toBe(first)
  controller.dispose()
  const state = controller.store.getSnapshot()
  pending.resolve(snapshot)
  expect(await first).toBe(false)
  expect(controller.store.getSnapshot()).toBe(state)
})

it('refreshes after an open page starts a cached read and joins duplicate refresh requests', async () => {
  const pending = Promise.withResolvers<MarketSkillCatalog>()
  const read = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(snapshot)
  const controller = createSkillCatalogController({ read, change: vi.fn() })
  const opening = controller.read(false)
  const checking = controller.read(true)
  expect(controller.read(true)).toBe(checking)
  pending.resolve({ ...snapshot, entries: [] })
  await opening
  expect(await checking).toBe(true)
  expect(read.mock.calls).toEqual([[false], [true]])
  expect(controller.store.getSnapshot().catalog).toEqual(snapshot)
  controller.dispose()
})

it('runs an install requested during a read instead of treating the read as installation', async () => {
  const pending = Promise.withResolvers<MarketSkillCatalog>()
  const install = vi.fn(async () => snapshot)
  const controller = createSkillCatalogController({ read: () => pending.promise, change: install })
  const reading = controller.read()
  const installing = controller.install([{ id: 'example', version: '1.1.0' }])
  expect(install).not.toHaveBeenCalled()
  pending.resolve(snapshot)
  await reading
  expect(await installing).toBe(true)
  expect(install).toHaveBeenCalledOnce()
  controller.dispose()
})

it('ends initial loading after a failed remote call and can retry', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValue(snapshot)
  const controller = createSkillCatalogController({ read, change: vi.fn() })
  expect(await controller.read()).toBe(false)
  expect(controller.store.getSnapshot()).toMatchObject({ busy: false, checked: true, catalog: { error: { diagnostic: 'Disconnected' } } })
  expect(await controller.read()).toBe(true)
  expect(controller.store.getSnapshot().catalog.error).toBeUndefined()
  controller.dispose()
})

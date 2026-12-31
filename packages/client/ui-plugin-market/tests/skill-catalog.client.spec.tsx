// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MarketSkillCatalog } from '@deepseek-ai/dsh-plugin-market/types'
import { SkillCatalogTab, SkillCatalogUpdates } from '../src/client/SkillCatalog.tsx'
import { skillEn } from '../src/client/skill-locales.ts'

afterEach(cleanup)

function setup(catalog: MarketSkillCatalog, checked = true) {
  const store = createSnapshotStore({ catalog, busy: false, checked, toast: null as number | null })
  const install = vi.fn(async () => true)
  const props = {
    useSkills: bindSnapshotSelector(store), read: vi.fn(async () => true), install, remove: vi.fn(async () => true),
    update: vi.fn(async () => true), clearToast: vi.fn(), resolveText: (text: Record<string, string>) => text.en ?? '',
    t: (key: string) => Object.entries(skillEn).find(([name]) => name === key)?.[1] ?? key,
  }
  return { store, props, install }
}

const row: MarketSkillCatalog['entries'][number] = {
  id: 'example', version: '1.1.0', title: { en: 'Example skill' }, description: { en: 'Example description' },
  url: 'https://catalog.test/example.zip', bytes: 10, sha256: 'a'.repeat(64), names: ['example'], status: 'available',
}

it('shows initial loading and asks for confirmation before first installation', () => {
  const f = setup({ available: true, fetchedAt: '', entries: [] }, false)
  const { rerender } = render(<SkillCatalogTab {...f.props} />)
  expect(screen.getByRole('status', { name: 'Loading skill catalog' })).toBeTruthy()
  f.store.set({ ...f.store.getSnapshot(), checked: true, catalog: { available: true, fetchedAt: '', entries: [row] } })
  rerender(<SkillCatalogTab {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Install' }))
  expect(f.install).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Install this skill?' }).textContent).toContain('Confirm that you trust this source.')
  const buttons = screen.getAllByRole('button', { name: 'Install' })
  fireEvent.click(buttons[buttons.length - 1]!)
  expect(f.install).toHaveBeenCalledWith([row])
})

it('shows newly published skills alongside installed updates and preserves failure details', () => {
  const update = { ...row, status: 'update' as const, installedVersion: '1.0.0' }
  const f = setup({ available: true, fetchedAt: '', entries: [{ ...row, includeInUpdates: true }, { ...update, id: 'installed' },
    { ...row, id: 'optional', title: { en: 'Optional skill' } }], error: { code: 'partial', diagnostic: 'Enablement failed' } })
  render(<SkillCatalogUpdates {...f.props} />)
  expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Enablement failed')
  expect(screen.getByRole('region', { name: 'Skill updates' }).textContent).toContain('Example skill')
  expect(screen.queryByText('Optional skill')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Update all skills' }))
  expect(f.props.update).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(f.install).toHaveBeenCalledWith([{ ...update, id: 'installed' }])
})

it('filters skill names and localized suites on this device without another catalog request', () => {
  const suite = { id: 'bundle', title: { en: 'Literature tools' }, names: ['papers'] }
  const f = setup({ available: true, fetchedAt: '', entries: [row, { ...row, id: 'notes', suite, names: ['papers'] }] })
  render(<SkillCatalogTab {...f.props} />)
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'ＰＡＰＥＲＳ' } })
  expect(screen.getByText('Literature tools (1)')).toBeTruthy()
  expect(document.querySelector('[data-market-skill="example"]')).toBeNull()
  fireEvent.change(search, { target: { value: 'no-such-id' } })
  expect(screen.getByRole('status').textContent).toContain('No matching skills')
  fireEvent.change(search, { target: { value: 'literature' } })
  expect(screen.getByText('Literature tools (1)')).toBeTruthy()
  expect(f.props.read).toHaveBeenCalledOnce()
})

it('offers separate install, update and removal confirmations for suite members', () => {
  const suite = { id: 'bundle', title: { en: 'Example suite' }, names: ['one', 'two', 'three'] }
  const first = { ...row, suite, id: 'one', names: ['one'] }
  const second = { ...row, suite, id: 'two', names: ['two'], status: 'update' as const, installedVersion: '1.0.0', removable: true }
  const local = { ...row, suite, id: 'three', names: ['three'], status: 'local' as const }
  const f = setup({ available: true, fetchedAt: '', entries: [first, second, local] })
  render(<SkillCatalogTab {...f.props} />)
  fireEvent.click(screen.getByText('Example suite (3)'))
  expect(screen.getByText('Local copy protected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Install missing skills (1)' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Install' }).at(-1)!)
  expect(f.install).toHaveBeenCalledWith([first])
  fireEvent.click(screen.getByRole('button', { name: 'Update suite (1)' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Install' }).at(-1)!)
  expect(f.install).toHaveBeenLastCalledWith([second])
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(f.props.remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' }).at(-1)!)
  expect(f.props.remove).toHaveBeenCalledWith({ id: 'two', version: '1.0.0' })
})

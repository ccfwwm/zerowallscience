// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationModelSelect, GroupedModelSelect } from '../src/account/client/GroupedModelSelect.js'
import { GroupCatalogStore } from '../src/account/client/group-catalog.js'

type Props = ComponentProps<typeof GroupedModelSelect>
let root: Root | undefined
let container: HTMLDivElement
let finish: () => void
let finished: Promise<void>
const getAnimationsDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  finished = new Promise(resolve => { finish = resolve })
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [{ finished }] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  if (root) {
    await act(async () => { finish(); root?.unmount() })
    root = undefined
  }
  container?.remove()
  if (getAnimationsDescriptor) Object.defineProperty(Element.prototype, 'getAnimations', getAnimationsDescriptor)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
  vi.unstubAllGlobals()
})

async function render() {
  const activeRoot = root
  if (!activeRoot) throw new Error('test root is not mounted')
  const state: ReturnType<Props['directory']['getSnapshot']> = {
    current: null, routable: true, groups: [], failures: [], status: 'ready', pending: null, error: null,
  }
  const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
  await act(async () => activeRoot.render(<GroupedModelSelect available
    directory={directory}
    catalog={new GroupCatalogStore()} load={() => {}} resolveText={() => ''}
    select={async () => ({ ok: true, value: undefined })} t={key => key} />))
  return container.querySelector('button')!
}
async function escape() {
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
}

describe('Grouped model menu motion and focus', () => {
  it.each(['codex', 'claude'])('hides the unrelated standard default in %s mode', async preset => {
    const state: ReturnType<Props['directory']['getSnapshot']> = {
      current: { provider: 'deepseek-official', model: 'deepseek-flash' }, routable: true, groups: [], failures: [], status: 'ready', pending: null, error: null,
    }
    const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
    await act(async () => root!.render(<ConversationModelSelect available directory={directory}
      catalog={new GroupCatalogStore()} load={() => {}} resolveText={() => ''} useProjection={(() => preset) as never}
      select={async () => ({ ok: true, value: undefined })} t={key => key} />))
    expect(container.querySelector('button')).toBeNull()
  })

  it('marks the selected cached route and disables it without disabling a matching name in a healthy group', async () => {
    const catalog = new GroupCatalogStore()
    const models = ['1', '2'].map(groupId => ({
      groupId, groupName: 'Project ' + groupId, modelId: 'gpt-test', providerId: 'cloud-' + groupId,
      baseUrl: 'https://example.org', stale: groupId === '1',
    }))
    catalog.update({ status: 'signedIn', models, balanceFreshness: 'stale', lowBalance: false })
    const state: ReturnType<Props['directory']['getSnapshot']> = {
      current: { provider: 'cloud-1', model: 'gpt-test' }, routable: true,
      groups: models.map(entry => ({ id: entry.providerId, name: entry.groupName, models: [{ id: entry.modelId, name: entry.modelId }] })),
      failures: [], status: 'ready', pending: null, error: null,
    }
    const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
    const select = vi.fn<Props['select']>()
    await act(async () => root!.render(<GroupedModelSelect available directory={directory} catalog={catalog}
      load={() => {}} resolveText={() => ''} select={select} t={key => key} />))
    const trigger = container.querySelector('button')!
    expect(trigger.textContent).toContain('stale')
    await act(async () => trigger.click())
    const choice = (label: string) => document.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!
    await act(async () => choice('model gpt-test').click())
    const stale = document.querySelector<HTMLButtonElement>('[role=menuitemradio]')!
    expect(stale.disabled).toBe(true)
    expect(stale.textContent).toContain('stale')
    await escape()
    await act(async () => choice('group Project 1').click())
    await act(async () => document.querySelector<HTMLButtonElement>('button[title="Project 2"]')!.click())
    expect(document.querySelector<HTMLButtonElement>('[role=menuitemradio]')!.disabled).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })

  it('focuses a choice after placement and keeps an inert panel until exit finishes', async () => {
    const trigger = await render()
    await act(async () => trigger.click())
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(panel.contains(document.activeElement)).toBe(true)
    await escape()
    expect(document.activeElement).toBe(trigger)
    expect(panel.hasAttribute('inert')).toBe(true)
    expect(panel.dataset.closing).toBe('true')
    expect(document.body.contains(panel)).toBe(true)
    await act(async () => finish())
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps a reopened panel active when an interrupted exit settles', async () => {
    const trigger = await render()
    await act(async () => trigger.click())
    await escape()
    await act(async () => trigger.click())
    await act(async () => finish())
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(panel).not.toBeNull()
    expect(panel.hasAttribute('inert')).toBe(false)
    expect(panel.contains(document.activeElement)).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })
})

it('uses the active route effort and multiplier and hides a previous account route during provider refresh', async () => {
  const catalog = new GroupCatalogStore()
  const route = { groupId: '7', groupName: 'Team', modelId: 'gpt-fixture', providerId: 'zerowall-ai-cloud-7-responses', baseUrl: 'https://example.org' }
  const previous = { ...route, groupId: '8', groupName: 'Removed', providerId: 'zerowall-ai-cloud-8-responses' }
  catalog.update({
    status: 'signedIn', models: [route], groups: [{ groupId: '7', groupName: 'Team', rateMultiplier: 0.001 }],
    balanceFreshness: 'current', lowBalance: false,
  })
  const state: ReturnType<Props['directory']['getSnapshot']> = {
    current: { provider: route.providerId, model: route.modelId }, routable: true,
    groups: [previous, route].map(row => ({ id: row.providerId, name: row.groupName, models: [{
      id: row.modelId, name: row.modelId, reasoning: { defaultEffort: 'medium', efforts: [
        { id: 'medium', name: 'Medium' }, { id: 'xhigh', name: 'Xhigh' },
      ] },
    }] })),
    failures: [], status: 'ready', pending: null, error: null,
  }
  const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
  const select = vi.fn<Props['select']>()
  await act(async () => root!.render(<GroupedModelSelect available directory={directory} catalog={catalog}
    load={() => {}} resolveText={() => ''} select={select} t={key => key} />))
  const trigger = container.querySelector('button')!
  expect(trigger.title).toBe('gpt-fixture · Team · 0.001× · Medium')
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="group Team"]')!.click())
  expect(document.querySelector('button[title="Removed"]')).toBeNull()
  expect(document.querySelector('button[title="Team"]')).not.toBeNull()
  await act(async () => catalog.clear())
  expect(trigger.textContent).toContain('unavailable')
  expect(trigger.textContent).not.toContain('0.001×')
  expect(select).not.toHaveBeenCalled()
})

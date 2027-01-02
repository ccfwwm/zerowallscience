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
  it.each([
    ['codex', 'responses', 'openai/gpt-fixture'],
    ['claude', 'messages', 'anthropic/claude-fixture'],
  ])('selects the exact DSH group, model and effort in %s mode', async (preset, protocol, modelId) => {
    const catalog = new GroupCatalogStore()
    const models = ['1', '2'].map(groupId => ({
      groupId, groupName: 'Team ' + groupId, modelId, providerId: 'zerowall-ai-cloud-' + groupId + '-' + protocol,
      baseUrl: 'https://example.org',
    }))
    catalog.update({ status: 'signedIn', models, balanceFreshness: 'current', lowBalance: false })
    const state: ReturnType<Props['directory']['getSnapshot']> = {
      current: { provider: models[0]!.providerId, model: modelId, reasoningEffort: 'low' }, routable: true,
      groups: models.map(row => ({ id: row.providerId, name: row.groupName, models: [{
        id: modelId, name: modelId, reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      }] })),
      failures: [], status: 'ready', pending: null, error: null,
    }
    const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
    const select = vi.fn<Props['select']>().mockResolvedValue({ ok: true, value: undefined })
    await act(async () => root!.render(<ConversationModelSelect available directory={directory} catalog={catalog}
      load={() => {}} resolveText={() => ''} useProjection={(() => preset) as never} select={select} t={key => key} />))
    const trigger = container.querySelector('button')!
    expect(trigger.title).toContain(modelId + ' · Team 1')
    expect(trigger.title).toContain('Low')
    await act(async () => trigger.click())
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="group Team 1"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('button[title="Team 2"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role=menuitemradio]')!.click())
    expect(select).toHaveBeenCalledExactlyOnceWith({ provider: models[1]!.providerId, model: modelId, reasoningEffort: 'low' })
    await act(async () => trigger.click())
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'effortLow')!.click())
    const range = document.querySelector<HTMLInputElement>('input[type=range]')!
    expect(document.activeElement).toBe(range)
    range.value = '1'
    await act(async () => { range.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true })) })
    expect(select).toHaveBeenLastCalledWith({ provider: models[0]!.providerId, model: modelId, reasoningEffort: 'high' })
  })

  it('identifies the active and next assistants, rate, history cost, and group access entry', async () => {
    const catalog = new GroupCatalogStore()
    const provider = 'zerowall-ai-cloud-2-messages'
    const model = 'claude-sonnet'
    const current = { provider, model }
    const previous = { provider: 'zerowall-ai-cloud-1-responses', model: 'gpt-model' }
    catalog.update({ status: 'signedIn', balanceFreshness: 'current', lowBalance: false,
      groups: [{ groupId: '2', groupName: 'Lab', rateMultiplier: 0.8 }],
      models: [{ groupName: 'Lab', groupId: '2', modelId: model, providerId: provider, baseUrl: 'https://example.org' }],
    })
    const state: ReturnType<Props['directory']['getSnapshot']> = {
      current, routable: true, groups: [{ id: provider, name: 'Lab', models: [{ id: model, name: model }] }],
      failures: [], status: 'ready', pending: null, error: null,
    }
    const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
    const openAssistants = vi.fn()
    const read = (key: string) => key === 'agentPreset' ? 'codex' : key === 'modelSelection' ? { lastUsed: previous } : { running: true }
    await act(async () => root!.render(<ConversationModelSelect available directory={directory} catalog={catalog}
      load={() => {}} resolveText={() => ''} useProjection={read as never} openAssistants={openAssistants}
      select={async () => ({ ok: true, value: undefined })} t={key => key} />))
    const trigger = container.querySelector('button')!
    expect(trigger.title).toContain('nextTurn · claude')
    expect(trigger.title).toContain('0.8×')
    await act(async () => trigger.click())
    const dialog = document.querySelector('[role=dialog]')!
    expect(dialog.textContent).toContain('currentTurn · codex')
    expect(dialog.textContent).toContain('nextTurn · claude')
    expect(dialog.textContent).toContain('transfer')
    await act(async () => [...dialog.querySelectorAll('button')].find(button => button.textContent === 'manageGroups')!.click())
    expect(openAssistants).toHaveBeenCalledOnce()
  })

  it('keeps the picker and account actions available while loading and when a preset has no matches', async () => {
    const state: ReturnType<Props['directory']['getSnapshot']> = {
      current: null, routable: null, groups: [], failures: [], status: 'idle', pending: null, error: null,
    }
    const directory: Props['directory'] = { subscribe: () => () => {}, getSnapshot: () => state, update: () => {}, set: () => {} }
    const load = vi.fn(), refresh = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    const openSync = vi.fn(), select = vi.fn<Props['select']>()
    const renderPreset = async (preset: string) => act(async () => root!.render(<ConversationModelSelect available directory={directory}
      catalog={new GroupCatalogStore()} load={load} refresh={refresh} openSync={openSync}
      resolveText={() => ''} useProjection={(() => preset) as never} select={select} t={key => key} />))
    await renderPreset('codex')
    expect(load).toHaveBeenCalledOnce()
    await act(async () => container.querySelector('button')!.click())
    expect(document.querySelector('[role=status]')?.textContent).toContain('syncing')
    state.status = 'ready'
    await renderPreset('claude')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await act(async () => container.querySelector('button')!.click())
    const chooseAction = async (key: string) => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === key)!.click())
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('empty')
    await chooseAction('reload')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('reloadFailed')
    await chooseAction('retry')
    expect(refresh).toHaveBeenCalledTimes(2)
    await chooseAction('openCloud')
    expect(openSync).toHaveBeenCalledOnce()
    expect(select).not.toHaveBeenCalled()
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

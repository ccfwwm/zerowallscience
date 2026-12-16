// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GroupedModelSelect } from '../src/account/client/GroupedModelSelect.js'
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

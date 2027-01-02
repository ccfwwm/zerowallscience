import { describe, expect, it, vi } from 'vitest'
import { apply as applyAccount } from '../src/account/client/index.js'
import { apply as applyClient } from '../src/client/index.js'
import type { Actions } from '../src/account/client/AiCloudAccountButton.js'
import type { AiCloudAccountSnapshot } from '../src/account/shared/types.js'
import { zh } from '../src/account/client/locales.js'

describe('AI Cloud navigation', () => {
  it('keeps account access in the footer and settings without adding sidebar pages or model shortcuts', () => {
    const register = vi.fn((_options: { name: string }, _component: unknown) => () => {})
    const ctx = {
      effect: vi.fn((factory: () => unknown) => factory()),
      locale: { register: vi.fn(() => () => {}), bind: () => (key: string) => key },
      slots: { inject: vi.fn((_slot: string, factory: () => unknown) => factory()), register },
      provide: vi.fn(), get: vi.fn(() => undefined), on: vi.fn(), inject: vi.fn(),
    }
    applyAccount(ctx as never)
    expect(register.mock.calls.map(call => call[0].name)).toEqual([
      'settings.onboarding', 'settings.models.header', 'sidebar.footer.action', 'sidebar.footer.action', 'conversation.hero.frame',
      'conversation.hero.starters', 'settings.section', 'settings.section', 'settings.section', 'plugins.bundle.config',
    ])
    expect(zh['account.nav']).toBe('登录 AI 云平台')
  })

  it.each(['funds', 'catalog'] as const)('merges a late %s response without overriding the newer account fields', async late => {
    const account: AiCloudAccountSnapshot = {
      status: 'signedIn', email: 'user@example.com', gatewayBaseUrl: 'https://code.aicodeme.xyz',
      models: [], lowBalance: false, balanceFreshness: 'stale',
    }
    let fundResponse!: (value: AiCloudAccountSnapshot) => void
    let catalogResponse!: (value: AiCloudAccountSnapshot) => void
    const funds = new Promise<AiCloudAccountSnapshot>(resolve => { fundResponse = resolve })
    const catalog = new Promise<AiCloudAccountSnapshot>(resolve => { catalogResponse = resolve })
    const remote = {
      cached: async () => ({ ok: true, value: { ...account, status: 'signedOut' } }),
      login: async () => ({ ok: true, value: account }),
      current: vi.fn(async () => ({ ok: true, value: await funds })),
      discoverModels: vi.fn(async () => ({ ok: true, value: await catalog })),
      hasSavedDefault: async () => ({ ok: true, value: false }),
    }
    let actions!: Actions
    const ctx = {
      effect: (factory: () => unknown) => factory(),
      locale: { register: () => () => {}, bind: () => (key: string) => key },
      slots: {
        inject: (_name: string, factory: () => unknown) => factory(),
        register: (entry: { name: string; id: string; inject(): Actions }) => {
          if (entry.name === 'sidebar.footer.action' && entry.id === 'zerowall-ai-cloud') actions = entry.inject()
          return () => {}
        },
      },
      provide: vi.fn(), get: (name: string) => name === 'remote:zerowallAccount' ? remote : undefined, on: vi.fn(), inject: vi.fn(),
    }
    applyAccount(ctx as never)
    await actions.login('user@example.com', 'fixture', false)
    const latestFunds = { ...account, balanceFreshness: 'current' as const, balance: 48, balanceUpdatedAt: '2026-01-01T11:22:00Z' }
    const latestDirectory = { ...account, modelSync: { checkedAt: '2026-01-01T11:21:00Z', status: 'succeeded' as const, groups: [] } }
    const snapshot = () => actions.surface!.getSnapshot()
    if (late === 'funds') {
      catalogResponse(latestDirectory)
      await vi.waitFor(() => expect(snapshot().syncing).toBe(false))
      fundResponse(latestFunds)
    } else {
      fundResponse(latestFunds)
      await vi.waitFor(() => expect(snapshot().refreshingBalance).toBe(false))
      catalogResponse(latestDirectory)
    }
    await vi.waitFor(() => expect(snapshot().account).toEqual({ ...latestFunds, modelSync: latestDirectory.modelSync }))
    expect(remote.current).toHaveBeenCalledOnce()
    expect(remote.discoverModels).toHaveBeenCalledOnce()
    expect(remote.discoverModels).toHaveBeenCalledWith(false, false)
    // Older Hosts have no failed-only parameter and would run a full discovery.
    await expect(actions.discoverModels(true)).rejects.toThrow('GROUP_RETRY_UNAVAILABLE')
    expect(remote.discoverModels).toHaveBeenCalledOnce()
    expect(snapshot().syncError).toBe('account.retryUnavailable')
  })

  it('mounts only the account client while keeping the generated cloud remotes', async () => {
    const unmount = vi.fn()
    const ctx = { remote: { $mount: vi.fn(async () => unmount) }, effect: vi.fn(), use: vi.fn() }
    await applyClient(ctx as never)
    expect(ctx.remote.$mount).toHaveBeenCalledOnce()
    expect(ctx.use).toHaveBeenCalledOnce()
    expect(ctx.use).toHaveBeenCalledWith(expect.objectContaining({ apply: applyAccount }))
  })
})

it.each([false, true])('rechecks a restored empty directory, preserves an overlapping full sync (%s) and follows the shared default', async full => {
  const account: AiCloudAccountSnapshot = {
    status: 'signedIn', email: 'user@example.test', gatewayBaseUrl: 'https://code.aicodeme.xyz',
    supportsGroupCheck: true, models: [], lowBalance: false, balanceFreshness: 'stale',
  }
  let finish!: () => void
  const checked = new Promise<void>(resolve => { finish = resolve })
  let completeCheck!: () => void
  const checking = new Promise<void>(resolve => { completeCheck = resolve })
  const remote = {
    cached: async () => ({ ok: true, value: account }),
    current: vi.fn(async () => { await checked; return { ok: true, value: { ...account, balanceFreshness: 'current', balance: 10 } } }),
    discoverModels: vi.fn(async (_failedOnly: boolean, existingOnly: boolean) => {
      if (existingOnly) await checking
      return { ok: true, value: { ...account, models: full && existingOnly ? [] : [{
        providerId: 'zerowall-ai-cloud-1-responses', modelId: 'gpt-fixture', groupId: '1', groupName: 'Group 1', baseUrl: 'https://code.aicodeme.xyz',
      }] } }
    }),
    hasSavedDefault: async () => ({ ok: true, value: false }),
  }
  let selected = { provider: 'zerowall-ai-cloud-1-responses', model: 'gpt-fixture', reasoningEffort: 'medium' }
  let receive!: () => void
  const models = {
    catalogState: {
      subscribe: (callback: () => void) => { receive = callback; return () => {} },
      getSnapshot: () => ({ status: 'ready', value: { default: selected } }),
    },
    refreshCatalog: async () => { receive() },
  }
  let actions!: Actions
  const ctx = {
    effect: (factory: () => unknown) => factory(),
    locale: { register: () => () => {}, bind: () => (key: string) => key },
    slots: {
      inject: (_name: string, factory: () => unknown) => factory(),
      register: (entry: { name: string; id: string; inject(): Actions }) => {
        if (entry.name === 'sidebar.footer.action' && entry.id === 'zerowall-ai-cloud') actions = entry.inject()
        return () => {}
      },
    },
    provide: vi.fn(), get: (name: string) => name === 'remote:zerowallAccount' ? remote : undefined, on: vi.fn(),
    inject: (names: string[], action: (scope: object) => void) => {
      if (names.length === 1 && names[0] === 'modelDirectories') action({ modelDirectories: models, effect: (factory: () => unknown) => factory() })
    },
  }
  applyAccount(ctx as never)
  await actions.getAccount()
  expect(remote.discoverModels).not.toHaveBeenCalled()
  finish()
  await vi.waitFor(() => expect(remote.discoverModels).toHaveBeenCalledExactlyOnceWith(false, true))
  const pending = full ? [actions.discoverModels(), actions.discoverModels()] : []
  completeCheck()
  await Promise.all(pending)
  await vi.waitFor(() => expect(actions.surface!.getSnapshot().account?.models).toHaveLength(1))
  if (full) expect(remote.discoverModels).toHaveBeenLastCalledWith(false, false)
  const snapshot = () => actions.surface!.getSnapshot()
  expect(snapshot().selection).toMatchObject(selected)
  expect(snapshot().account?.balance).toBe(10)
  selected = { ...selected, provider: 'zerowall-ai-cloud-2-responses', reasoningEffort: 'low' }
  receive()
  expect(snapshot().selection).toMatchObject(selected)
  expect(remote.discoverModels).toHaveBeenCalledTimes(full ? 2 : 1)
})

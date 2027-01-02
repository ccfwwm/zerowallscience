import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AssistantRoutes, assistantChoices, type AccountView } from '../src/host/assistant-routes.js'
import { permittedTools } from '../src/host/codex-conversation.js'

function account(): AccountView {
  return {
    status: 'signedIn', email: 'test@example.test', gatewayBaseUrl: 'https://gateway.example.test',
    groups: [{ groupId: 'g1', rateMultiplier: 1.2 }, { groupId: 'g2', rateMultiplier: 0.8 }],
    models: ['claude-sonnet-4-6', 'openai/gpt-5.4', 'anthropic/claude-opus-4-6', 'gpt-image-2', 'gemini', 'gpt-stale'].map((modelId, index) => ({
      providerId: 'zerowall-ai-cloud-' + index, modelId, groupId: index === 0 ? 'g1' : 'g2', groupName: 'Group ' + index, stale: index === 5,
    })),
  }
}

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'assistant-grants-'))
  roots.push(root)
  const state = { current: account(), revision: 0 }
  const reader = { cached: async () => state.current, identityRevision: () => state.revision }
  const create = () => new AssistantRoutes(root, () => reader)
  const routes = create()
  const view = await routes.panel()
  const claude = view.choices.find(item => item.engine === 'claude')!
  const codex = view.choices.find(item => item.engine === 'codex')!
  return { create, view, claude, codex, routes, state, file: join(root, 'assistant-grants.json') }
}

describe('cloud assistant routes and conversation preferences', () => {
  it('excludes unsupported, stale and media routes and presents lower known rates first', () => {
    expect(assistantChoices(account()).map(item => item.model)).toEqual(['openai/gpt-5.4', 'anthropic/claude-opus-4-6', 'claude-sonnet-4-6'])
  })
  it('uses legacy per-model group names without inventing a rate or restoring deleted groups', () => {
    const data = account()
    delete data.groups
    const rows = assistantChoices(data)
    expect(rows).toHaveLength(3)
    expect(rows.every(row => row.multiplier === undefined)).toBe(true)
    data.groups = []
    expect(assistantChoices(data)).toEqual([])
  })
  it('prefers dedicated groups and skips review-only models and incompatible protocols', () => {
    const data = account()
    const row = data.models[1]!
    data.models = [
      { ...row, groupName: 'Free', modelId: 'gpt-6' },
      { ...row, groupName: 'Codex Pro', groupId: 'g1', modelId: 'gpt-5.9' },
      { ...row, groupName: 'Codex Pro', groupId: 'g1', modelId: 'gpt-5.10' },
      { ...row, modelId: 'codex-auto-review' },
      { ...row, providerId: 'zerowall-ai-cloud-1-messages' },
      { ...row, providerId: 'zerowall-ai-cloud-1-responses', modelId: 'claude-sonnet-4-6' },
    ]
    expect(assistantChoices(data).map(item => item.model)).toEqual(['gpt-5.10', 'gpt-5.9', 'gpt-6'])
  })
  it('starts both assistants and changes groups without reading a saved choice or writing preferences', async () => {
    const { routes, claude, codex, file, view } = await fixture()
    expect(view.collaboration).toBe(true)
    expect(view.chatDefaults).toEqual({})
    for (const item of view.choices) {
      await expect(routes.require(item.engine, false, item)).resolves.toMatchObject({ choiceId: item.id, routeId: item.routeId })
    }
    await expect(routes.require('claude', true)).resolves.toMatchObject({ choiceId: claude.id })
    await expect(routes.require('codex', true)).resolves.toMatchObject({ choiceId: codex.id })
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('ignores retired group lists and unavailable saved defaults even when collaboration was turned off', async () => {
    const { create, claude, codex, file, view } = await fixture()
    await writeFile(file, JSON.stringify({ schema: 1, collaboration: false, claude: view.choices.at(-1)!.id, codex: 'obsolete',
      groups: { codex: [], claude: [claude.routeId] } }))
    const restored = create()
    for (const item of view.choices) {
      await expect(restored.require(item.engine, false, item)).resolves.toMatchObject({ choiceId: item.id })
    }
    await expect(restored.require('codex', true)).rejects.toMatchObject({ code: 'ASSISTANT_DISABLED' })
    await restored.collaborate(true)
    expect(restored.selection('claude')?.model).toBe(claude.model)
    expect(restored.selection('codex')?.model).toBe(codex.model)
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('groups')
  })

  it('uses the conversation before chat preferences for delegation and never writes account text', async () => {
    const { routes, create, claude, codex, view, file, state } = await fixture()
    const other = view.choices.find(row => row.engine === 'claude' && row.id !== claude.id)!
    await expect(routes.setChatDefault('claude', codex.id)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    const active = await routes.require('claude', false, claude)
    const runner = { startupSeconds: 30, effort: 'high', autoInstall: false } as const
    await Promise.all([routes.setChatDefault('claude', other.id),
      routes.setChatDefault('codex', codex.id), routes.saveCodexSettings(runner)])
    routes.check('claude', active, false)
    expect(await readFile(file, 'utf8')).not.toMatch(/example|Group|claude-opus|openai|gateway/u)
    const restored = create()
    expect((await restored.panel()).chatDefaults).toEqual({ claude: other.id, codex: codex.id })
    expect(restored.codexSettings).toEqual(runner)
    expect(await restored.require('claude', false, claude)).toMatchObject({ routeId: claude.routeId })
    expect(await restored.require('claude', true)).toMatchObject({ routeId: other.routeId })
    const previous = { provider: claude.provider, model: claude.model, reasoningEffort: 'medium' }
    expect(restored.delegation('claude', codex, previous)).toEqual(previous)
    expect(restored.delegation('claude', { ...codex, reasoningEffort: 'high' })).toMatchObject({ model: other.model, reasoningEffort: 'high' })
    expect(restored.delegation('codex', { ...codex, reasoningEffort: 'low' })).toMatchObject({ model: codex.model, reasoningEffort: 'low' })
    expect(restored.delegation('codex', { ...claude, reasoningEffort: 'low' })).toMatchObject({ model: codex.model, reasoningEffort: 'high' })
    expect(restored.delegation('claude', codex, { ...previous, model: 'claude-missing' })).toBeUndefined()
    await restored.setChatDefault('claude', '')
    expect((await restored.panel()).chatDefaults).toEqual({ codex: codex.id })
    state.current.email = 'different@example.test'
    expect((await restored.panel()).chatDefaults).toEqual({})
    expect(restored.selection('claude')?.model).toBe(claude.model)
    await restored.clear()
    state.current.email = account().email
    const signedBackIn = create()
    expect((await signedBackIn.panel()).chatDefaults).toEqual({})
    expect(signedBackIn.codexSettings).toEqual(runner)
  })

  it('follows compatible conversation models and effort unless explicitly configured', async () => {
    const { routes, claude, state } = await fixture()
    const extra = { ...state.current.models[1]!, groupId: 'g1', providerId: 'zerowall-ai-cloud-other', modelId: 'gpt-next', reasoningEfforts: ['high'] }
    state.current.models.push(extra)
    const other = (await routes.panel()).choices.find(item => item.model === 'claude-sonnet-4-6')!
    expect(routes.delegation('codex', { ...other, reasoningEffort: 'high' })).toEqual({
      provider: extra.providerId, model: extra.modelId, reasoningEffort: 'high',
    })
    expect(routes.delegation('codex', { ...other, reasoningEffort: 'low' })).not.toHaveProperty('reasoningEffort')
    await routes.saveCodexSettings({ effort: 'medium' })
    expect(routes.delegation('codex', { ...claude, reasoningEffort: 'low' })?.reasoningEffort).toBe('medium')
    await routes.saveCodexSettings({})
    expect(routes.delegation('codex', { ...claude, reasoningEffort: 'low' })?.reasoningEffort).toBe('low')
  })

  it.each(['missing', 'invalid', 'signedOut'])('rejects unavailable cloud credentials (%s)', async status => {
    const { routes, state, claude } = await fixture()
    if (status === 'signedOut') state.current.status = status
    else state.current.credentialState = status
    expect((await routes.panel()).choices).toEqual([])
    await expect(routes.require('claude', false, claude)).rejects.toMatchObject({ code: 'ASSISTANT_ACCOUNT' })
  })

  it('only shares a native history binding across models of one account route', async () => {
    const { routes, state, codex } = await fixture()
    const current = state.current.models[1]!
    state.current.models.push(
      { ...current, modelId: 'gpt-new' },
      { ...current, modelId: 'gpt-other', groupId: 'g1' },
      { ...current, modelId: 'gpt-invalid', providerId: 'zerowall-ai-cloud-g2-completions' },
    )
    const rows = (await routes.panel()).choices
    expect(rows.some(row => row.model === 'gpt-invalid')).toBe(false)
    const next = rows.find(row => row.model === 'gpt-new')!
    expect(next.routeId).toBe(codex.routeId)
    expect(next.id).not.toBe(codex.id)
    await routes.setChatDefault('codex', next.id)
    const grant = await routes.require('codex', false)
    expect(grant.legacyGrants.has(codex.id)).toBe(true)
    expect(grant.legacyGrants.has(rows.find(row => row.model === 'gpt-other')!.id)).toBe(false)
    const requested = { provider: current.providerId, model: codex.model }
    const selected = await routes.require('codex', false, requested)
    expect(selected).toMatchObject({ ...requested, choiceId: codex.id, routeId: next.routeId })
    expect(routes.selection('codex')?.model).toBe(next.model)
    await expect(routes.require('codex', true, requested)).resolves.toMatchObject(requested)
    await expect(routes.require('codex', false, { ...requested, model: 'gpt-other' })).resolves.toMatchObject({ groupId: 'g1' })
    await expect(routes.require('codex', false, { ...requested, provider: 'zerowall-ai-cloud-other' })).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    await routes.verifyCredentials('codex', selected)
    current.stale = true
    expect(() => routes.check('codex', selected, false)).toThrow()
  })
  it('checks legacy snapshots after key lookup and rejects a sign-out even if the same account returns', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-legacy-'))
    roots.push(root)
    let current = account()
    const source = { cached: async () => current }
    const routes = new AssistantRoutes(root, () => source)
    const codex = (await routes.panel()).choices.find(item => item.engine === 'codex')!
    await routes.setChatDefault('codex', codex.id)
    const first = await routes.require('codex', false)
    current = { ...current, balance: 5 }
    expect(routes.update(current)).toBe(false)
    await routes.verifyCredentials('codex', first)
    current = { ...current, email: 'other@example.test' }
    await expect(routes.verifyCredentials('codex', first)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    current = account()
    const second = await routes.require('codex', false)
    routes.update({ status: 'signedOut', models: [] })
    routes.update(current)
    expect(() => routes.check('codex', second, false)).toThrow()
    const third = await routes.require('codex', false)
    routes.disconnect()
    expect(routes.selection('codex')).toBeUndefined()
    await expect(routes.verifyCredentials('codex', third)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
  })
  it.each(['email', 'gateway', 'rate', 'stale', 'group', 'model'])('stops on a changed %s without substituting another group', async field => {
    const { routes, codex, state } = await fixture()
    const active = await routes.require('codex', false, codex)
    const { current } = state
    if (field === 'email') current.email = 'other@example.test'
    if (field === 'gateway') current.gatewayBaseUrl = 'https://other.example.test'
    if (field === 'rate') current.groups![1]!.rateMultiplier = 1.5
    if (field === 'group') current.models[1]!.groupId = 'g1'
    if (field === 'model') current.models[1]!.modelId = 'gpt-new'
    if (field === 'stale') current.models[1]!.stale = true
    await routes.refresh()
    expect(() => routes.check('codex', active, false)).toThrow()
    if (field === 'model' || field === 'stale') {
      await expect(routes.require('codex', false, codex)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    }
  })
  it('blocks a changed identity after credential lookup and distinguishes current from stale balance', async () => {
    const { routes, claude, state } = await fixture()
    await routes.setChatDefault('claude', claude.id)
    state.current.balance = 0
    state.current.balanceFreshness = 'stale'
    const consent = await routes.require('claude', false)
    ++state.revision
    expect(() => routes.check('claude', consent, false)).toThrow()
    state.current.balanceFreshness = 'current'
    await expect(routes.require('claude', false)).rejects.toMatchObject({ code: 'ASSISTANT_BALANCE' })
  })
  it('keeps main chat usable while pausing collaboration when preferences are damaged', async () => {
    const { create, file } = await fixture()
    await writeFile(file, '{"schema":1,"collaboration":"off"}')
    const reader = create()
    expect(await reader.panel()).toMatchObject({ preferencesUnavailable: true, collaboration: false })
    await expect(reader.collaborate(true)).rejects.toMatchObject({ code: 'ASSISTANT_PREFERENCES' })
    await expect(reader.require('claude', false)).resolves.toMatchObject({ model: 'anthropic/claude-opus-4-6' })
    await expect(reader.require('codex', true)).rejects.toMatchObject({ code: 'ASSISTANT_DISABLED' })
    expect(reader.enabled).toBe(false)
  })
  it('limits both native bridges to the other assistant, with no further delegation from children', () => {
    const tools = ['claude_subagent', 'zerowall_codex_subagent', 'subagent_codex', 'subagent', 'send_message', 'read']
      .map(name => ({ name, description: name, parameters: { type: 'object' } }))
    for (const engine of ['claude', 'codex'] as const) {
      expect(permittedTools(tools, engine, true, true).map(item => item.name)).toEqual(['read'])
      expect(permittedTools(tools, engine, false, false).map(item => item.name)).toEqual(['read'])
      expect(permittedTools(tools, engine, false, true).map(item => item.name)).toEqual([engine === 'claude' ? 'zerowall_codex_subagent' : 'claude_subagent', 'read'])
    }
  })
})

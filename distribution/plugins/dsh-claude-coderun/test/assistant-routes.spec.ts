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

describe('assistant approvals on this device', () => {
  it('excludes unsupported, stale and media routes and presents lower known rates first', () => {
    expect(assistantChoices(account()).map(item => item.model)).toEqual(['openai/gpt-5.4', 'anthropic/claude-opus-4-6', 'claude-sonnet-4-6'])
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
  it('suggests without consenting, persists each exact approved route and never stores account text', async () => {
    const { routes, claude, codex, file, create, view } = await fixture()
    expect(view.collaboration).toBe(true)
    expect(view.choices.every(item => !item.approved)).toBe(true)
    await expect(routes.require('codex', false)).rejects.toMatchObject({ code: 'ASSISTANT_AUTH' })
    await expect(routes.authorize('claude', codex.id)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    await Promise.all([routes.authorize('codex', codex.id), routes.authorize('claude', claude.id)])
    const restored = create()
    expect((await restored.require('codex', true)).model).toBe(codex.model)
    expect(restored.selection('claude')?.model).toBe(claude.model)
    expect(await readFile(file, 'utf8')).not.toMatch(/example|Group|claude-opus|openai|gateway/u)
    await restored.collaborate(false)
    await expect(restored.require('codex', true)).rejects.toMatchObject({ code: 'ASSISTANT_DISABLED' })
    expect((await restored.require('codex', false)).model).toBe(codex.model)
    await restored.authorize('codex', '')
    expect(restored.selection('codex')).toBeUndefined()
    expect(restored.selection('claude')).toBeDefined()
    await restored.clear()
    expect((await create().panel()).choices.every(item => !item.approved)).toBe(true)
  })
  it('only shares a native history binding across models of one authorized route', async () => {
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
    await routes.authorize('codex', next.id)
    const grant = await routes.require('codex', false)
    expect(grant.legacyGrants.has(codex.id)).toBe(true)
    expect(grant.legacyGrants.has(rows.find(row => row.model === 'gpt-other')!.id)).toBe(false)
    await expect(routes.require('codex', false, { provider: current.providerId, model: codex.model }))
      .rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
  })
  it.each(['email', 'gateway', 'rate', 'stale', 'group', 'model'])('stops on a changed %s without substituting another group', async field => {
    const { routes, codex, state } = await fixture()
    await routes.authorize('codex', codex.id)
    const { current } = state
    if (field === 'email') current.email = 'other@example.test'
    if (field === 'gateway') current.gatewayBaseUrl = 'https://other.example.test'
    if (field === 'rate') current.groups![1]!.rateMultiplier = 1.5
    if (field === 'group') current.models[1]!.groupId = 'g1'
    if (field === 'model') current.models[1]!.modelId = 'gpt-new'
    if (field === 'stale') current.models[1]!.stale = true
    await expect(routes.require('codex', false)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    expect(routes.selection('codex')).toBeUndefined()
  })
  it('blocks a changed identity after credential lookup and distinguishes current from stale balance', async () => {
    const { routes, claude, state } = await fixture()
    await routes.authorize('claude', claude.id)
    state.current.balance = 0
    state.current.balanceFreshness = 'stale'
    const consent = await routes.require('claude', false)
    ++state.revision
    expect(() => routes.check('claude', consent, false)).toThrow()
    state.current.balanceFreshness = 'current'
    await expect(routes.require('claude', false)).rejects.toMatchObject({ code: 'ASSISTANT_BALANCE' })
  })
  it('rejects damaged state without silently reenabling collaboration', async () => {
    const { create, file } = await fixture()
    await writeFile(file, '{"schema":1,"collaboration":"off"}')
    const reader = create()
    await expect(reader.panel()).rejects.toMatchObject({ code: 'ASSISTANT_PREFERENCES' })
    expect(reader.enabled).toBe(false)
  })
  it('limits both native bridges to the other approved assistant, with no further delegation from children', () => {
    const tools = ['claude_subagent', 'zerowall_codex_subagent', 'subagent_codex', 'subagent', 'send_message', 'read']
      .map(name => ({ name, description: name, parameters: { type: 'object' } }))
    for (const engine of ['claude', 'codex'] as const) {
      expect(permittedTools(tools, engine, true, true).map(item => item.name)).toEqual(['read'])
      expect(permittedTools(tools, engine, false, false).map(item => item.name)).toEqual(['read'])
      expect(permittedTools(tools, engine, false, true).map(item => item.name)).toEqual([engine === 'claude' ? 'zerowall_codex_subagent' : 'claude_subagent', 'read'])
    }
  })
})

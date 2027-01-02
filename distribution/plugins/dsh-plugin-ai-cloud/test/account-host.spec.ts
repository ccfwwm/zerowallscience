import { describe, expect, it, vi } from 'vitest'
import { AiCloudClient, type AccountSecretStore } from '../src/host/index.js'

class MemorySecrets implements AccountSecretStore {
  readonly values = new Map<string, string>()
  async get(key: string): Promise<string | undefined> { return this.values.get(key) }
  async set(key: string, value: string): Promise<void> { this.values.set(key, value) }
  async delete(key: string): Promise<void> { this.values.delete(key) }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

describe('AI Cloud account client', () => {
  it('binds one-use desktop launches to the authenticated identity and callback', async () => {
    const secrets = new MemorySecrets()
    const callback = 'https://canvas.aicodeme.xyz/api/studio/callback'
    let url = callback
    const code = 'z'.repeat(43)
    let state = ''
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith('/auth/login')) return json({ data: { access_token: 'test-token', user: { id: 44 } } })
      expect(String(input)).toMatch(/\/creative-studio\/handoff$/u)
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token')
      const payload = JSON.parse(String(init?.body))
      expect(payload.application).toBe('canvas')
      expect(payload.target_origin).toBe('https://canvas.aicodeme.xyz')
      expect(payload.callback_path).toBe('/api/studio/callback')
      expect(payload.state).toMatch(/^[\w-]{43}$/u)
      state = payload.state
      return json({ data: { callback_url: url, code } })
    })
    const client = new AiCloudClient({ fetch: fetcher, secrets, deferSync: true })
    await client.login({ email: 'user@example.test', password: 'fixture' })
    expect(JSON.parse(secrets.values.get('zerowall.ai-cloud.session')!).userId).toBe(44)
    const result = await client.projectLogin('canvas')
    expect(result).toEqual({ url, proof: code + '.' + state })
    expect([...secrets.values.values()].join('')).not.toContain(code)
    await expect(client.projectLogin('unknown')).rejects.toThrow()
    for (url of [callback + '?x=1', callback + '#other', callback + '/other', callback.replace('https:', 'http:'),
      callback.replace('canvas.', 'ppt.'), callback.replace('.xyz', '.xyz.example.test'), callback.replace('https://', 'https://user@')]) {
      await expect(client.projectLogin('canvas')).rejects.toThrow()
    }
  })

  it('opens PPT from a restored desktop session without another password or model key', async () => {
    const secrets = new MemorySecrets()
    const original = new AiCloudClient({ secrets, deferSync: true, fetch: async () => json({ access_token: 'fixture-session' }) })
    await original.login({ email: 'user@example.test', password: 'fixture' })
    const url = 'https://ppt.aicodeme.xyz/api/v1/auth/sub2api/callback'
    const states = new Set<string>()
    const issue = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe('https://code.aicodeme.xyz/api/v1/creative-studio/handoff')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-session')
      const body = JSON.parse(String(init?.body))
      expect(body).toEqual({
        application: 'presenton', callback_path: '/api/v1/auth/sub2api/callback',
        target_origin: 'https://ppt.aicodeme.xyz', state: expect.stringMatching(/^[\w-]{43}$/u),
      })
      states.add(body.state)
      return json({ data: { callback_url: url, code: 'a'.repeat(43) } })
    })
    const upgraded = new AiCloudClient({ secrets, deferSync: true, fetch: issue })
    for (let i = 0; i < 2; i++) {
      const launch = await upgraded.projectLogin('presenton')
      expect(launch.url).toBe(url)
      expect(states.has(launch.proof.split('.')[1]!)).toBe(true)
    }
    expect(states.size).toBe(2)
    expect(issue).toHaveBeenCalledTimes(2)
  })

  it('recovers an expired saved session once before issuing a new project login', async () => {
    const secrets = new MemorySecrets()
    let logins = 0
    const grants: string[] = []
    const url = 'https://canvas.aicodeme.xyz/api/studio/callback'
    const client = new AiCloudClient({ secrets, deferSync: true, fetch: async (input, init) => {
      if (String(input).endsWith('/auth/login')) return json({ access_token: 'token-' + ++logins, user: { id: 42 } })
      if (String(input).endsWith('/auth/me')) return json({}, 401)
      if (!String(input).endsWith('/creative-studio/handoff')) throw new Error('Unexpected endpoint')
      const auth = new Headers(init?.headers).get('authorization')!
      grants.push(auth)
      if (auth === 'Bearer token-1') return json({}, 401)
      return json({ data: { callback_url: url, code: 'b'.repeat(43) } })
    } })
    await client.login({ email: 'user@example.test', password: 'fixture', rememberPassword: true })
    expect((await client.projectLogin('canvas')).url).toBe(url)
    expect(grants).toEqual(['Bearer token-1', 'Bearer token-2'])
    expect(logins).toBe(2)
  })

  it('rotates a near-expiry account once for both projects without saving a password or sharing refresh tokens', async () => {
    const secrets = new MemorySecrets()
    const fresh = vi.fn(() => json({ access_token: 'new-session', refresh_token: 'rotated', expires_in: 3600 }))
    const client = new AiCloudClient({ secrets, deferSync: true, fetch: async (input, init) => {
      if (String(input).endsWith('/auth/login')) return json({ access_token: 'old-session', refresh_token: 'initial', expires_in: 60 })
      if (String(input).endsWith('/auth/refresh')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: 'initial' })
        return fresh()
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer new-session')
      const request = JSON.parse(String(init?.body))
      return json({ code: 'a'.repeat(43), callback_url: request.target_origin + request.callback_path })
    } })
    await client.login({ email: 'user@example.test', password: 'fixture', rememberPassword: false })
    const issued = await Promise.all(['canvas', 'presenton'].map(name => client.projectLogin(name)))
    expect(fresh).toHaveBeenCalledOnce()
    for (const launch of issued) expect(launch.expiresAt).toBeGreaterThan(Date.now() + 3_500_000)
    expect(JSON.stringify([issued, await client.cached()])).not.toContain('rotated')
    expect(JSON.parse(secrets.values.get('zerowall.ai-cloud.session')!).refreshToken).toBe('rotated')
  })

  it('rejects outstanding project logins on sign-out', async () => {
    const secrets = new MemorySecrets()
    let finish!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>(async input => {
      if (String(input).endsWith('/auth/login')) return json({ access_token: 'auth-token' })
      return new Promise(resolve => { finish = resolve })
    })
    const client = new AiCloudClient({ fetch: fetcher, secrets, deferSync: true })
    await client.login({ email: 'user@example.test', password: 'fixture' })
    const request = client.projectLogin('presenton')
    await vi.waitFor(() => expect(finish).toBeDefined())
    await client.logout()
    finish(json({ code: 'a'.repeat(43), callback_url: 'https://ppt.aicodeme.xyz/api/v1/auth/sub2api/callback' }))
    await expect(request).rejects.toThrow()
    await expect(client.projectLogin('presenton')).rejects.toThrow()
  })

  it('returns login before billing and discovery, and never reports absent funds as a fresh zero', async () => {
    const secrets = new MemorySecrets()
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'token' } })
      if (url.endsWith('/auth/me')) return json({ data: { currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 1, name: 'Test', rate_multiplier: 0.3 }] })
      if (url.includes('/keys?')) return json({ data: [{ group_id: 1, key: 'fixture' }] })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'gpt-6.3-astra' }] })
      throw new Error('Unexpected operation')
    })
    const client = new AiCloudClient({ fetch: fetcher, secrets, deferSync: true })
    const login = await client.login({ email: 'user@example.test', password: 'fixture' })
    expect(login.balanceFreshness).toBe('stale')
    expect(fetcher).toHaveBeenCalledOnce()
    const [account, first, second] = await Promise.all([client.current(), client.discoverModels(), client.discoverModels()])
    expect(account.balanceFreshness).toBe('stale')
    expect(first).toEqual(second)
    expect(first.balanceFreshness).toBe('stale')
    expect((await client.cached()).models).toHaveLength(1)
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/v1/models'))).toHaveLength(1)
  })

  it('rotates an expired access token once for a concurrent balance read without signing in again', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'user@example.com', accessToken: 'old', refreshToken: 'renew',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith('/auth/refresh')) return json({ data: { access_token: 'rotated', refresh_token: 'new' } })
      if (String(input).endsWith('/auth/me')) return new Headers(init?.headers).get('authorization') === 'Bearer rotated'
        ? json({ data: { balance: 32 } }) : json({}, 401)
      throw new Error('Unexpected endpoint')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
    const [first, second] = await Promise.all([client.current(), client.current()])
    expect(first).toEqual(second)
    expect(first).toMatchObject({ status: 'signedIn', balance: 32, balanceFreshness: 'current', balanceUpdatedAt: expect.any(String) })
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(JSON.stringify(first)).not.toContain('rotated')
  })

  it('keeps existing group grants when a legacy session renews through its saved password', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    const email = 'same@example.com'
    const group = 'zerowall.ai-cloud.group.3'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl, email, accessToken: 'old', userId: 4, balance: 1, currency: 'CNY', groupIds: ['3'],
      models: [{ groupId: '3', groupName: 'Test', providerId: 'zerowall-ai-cloud-3-messages', modelId: 'claude-fixture', baseUrl }],
    }))
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl, email, password: 'fixture' }))
    secrets.values.set(group, 'same-grant')
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ data: { access_token: 'renewed', user: { id: 4 } } }))
      .mockResolvedValueOnce(json({ data: { id: 4, balance: 5 } }))
    const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
    const state = await client.current()
    expect(state).toMatchObject({ status: 'signedIn', balance: 5, balanceFreshness: 'current', models: [{ modelId: 'claude-fixture' }] })
    expect(fetcher.mock.calls.map(([url]) => String(url).slice(baseUrl.length))).toEqual(['/api/v1/auth/me', '/api/v1/auth/login', '/api/v1/auth/me'])
    expect(secrets.values.get(group)).toBe('same-grant')
  })

  it('stops account grants and retries after an identity change during renewal', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    const email = 'same@example.com'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl, email, accessToken: 'old', userId: 3, balance: 1, currency: 'CNY', groupIds: ['3'], models: [],
    }))
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl, email, password: 'fixture' }))
    secrets.values.set('zerowall.ai-cloud.group.3', 'old-grant')
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ data: { access_token: 'other', user: { id: 9 } } }))
    const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
    const revision = client.revision
    expect(await client.current()).toMatchObject({ status: 'authExpired', models: [] })
    expect(client.revision).toBeGreaterThan(revision)
    expect(secrets.values.has('zerowall.ai-cloud.group.3')).toBe(false)
    expect((await client.current()).status).toBe('authExpired')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('drops a saved address returned from storage after it was forgotten', async () => {
    const secrets = new MemorySecrets()
    const saved = JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'old@example.test', password: 'fixture' })
    let release!: (value: string) => void
    vi.spyOn(secrets, 'get').mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const client = new AiCloudClient({ secrets, deferSync: true })
    const loaded = client.savedLogin()
    await client.forgetLogin()
    release(saved)
    await expect(loaded).resolves.toBeUndefined()
  })

  it('keeps a manual sign-out in force after an explicit sign-in fails', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'user@example.com', password: 'invalid',
    }))
    const fetcher = vi.fn<typeof fetch>(async () => json({}, 401))
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const previous = client.revision
    await client.logout()
    expect(client.revision).toBeGreaterThan(previous)
    await expect(client.relogin()).rejects.toThrow()
    expect((await client.current()).status).toBe('signedOut')
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('rejects malformed key listings without attempting to create keys', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: [], models: [],
    }))
    const fetcher = vi.fn<typeof fetch>(async input => String(input).endsWith('/groups/available')
      ? json({ data: [{ id: 1, name: 'A', enabled: true }] }) : json({ data: { missing: true } }))
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const result = await client.discoverModels()
    expect(result.modelSync?.status).toBe('failed')
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  })

  it('filters echoed login input from gateway errors', async () => {
    const client = new AiCloudClient({ secrets: new MemorySecrets(), fetch: async () => json({ message: 'account failed fixture-password' }, 401) })
    await expect(client.login({ email: 'test@example.com', password: 'fixture-password' })).rejects.toThrow(/^AI Cloud returned HTTP 401\.$/u)
  })

  it('prefers XYZ direct access by default and preserves HK and CN as ordered backups', async () => {
    const client = new AiCloudClient({ secrets: new MemorySecrets(), fetch: vi.fn() })
    const gateways = await client.gateways()
    expect(gateways.map(gateway => gateway.baseUrl)).toEqual([
      'https://code.aicodeme.xyz', 'https://hkcode.aicodeme.xyz', 'https://code.aicodeme.cn',
    ])
    expect(gateways.filter(gateway => gateway.preferred).map(gateway => gateway.baseUrl)).toEqual(['https://code.aicodeme.xyz'])
  })

  it('probes every gateway three times without credentials and reports median latency', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init })
      return json({ registration_enabled: true })
    })
    const client = new AiCloudClient({
      secrets: new MemorySecrets(), fetch: fetcher,
      bases: ['https://code.aicodeme.xyz', 'https://hkcode.aicodeme.xyz'],
    })

    const result = await client.probeGateways()

    expect(result).toHaveLength(2)
    expect(result.every(gateway => gateway.status === 'ready' && gateway.successes === 3 && gateway.medianMs !== undefined)).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(6)
    expect(calls.every(({ url, init }) => url.endsWith('/api/v1/settings/public')
      && init?.credentials === 'omit'
      && init?.method === 'GET'
      && init?.redirect === 'error')).toBe(true)
    expect(calls.every(({ init }) => !(init?.headers as Record<string, string> | undefined)?.authorization)).toBe(true)
  })

  it('classifies public gateway probe HTTP, timeout, and network failures', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => {
      const host = new URL(String(input)).hostname
      if (host === 'http.example') return json({ message: 'down' }, 503)
      if (host === 'timeout.example') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      throw new Error('connection refused')
    })
    const client = new AiCloudClient({
      secrets: new MemorySecrets(), fetch: fetcher,
      bases: ['https://http.example', 'https://timeout.example', 'https://network.example'],
    })

    const result = await client.probeGateways()

    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ baseUrl: 'https://http.example', status: 'failed', successes: 0, failure: 'http' }),
      expect.objectContaining({ baseUrl: 'https://timeout.example', status: 'failed', successes: 0, failure: 'timeout' }),
      expect.objectContaining({ baseUrl: 'https://network.example', status: 'failed', successes: 0, failure: 'network' }),
    ]))
    expect(fetcher).toHaveBeenCalledTimes(9)
  })

  it('prefers personal rates, falls back to group rates including zero, and reads saved metadata without network or secret writes', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [
        { id: 1, name: 'Economy', description: 'Platform supplied\nDetails', rate_multiplier: 0 },
        { id: 2, name: 'Pro', rate_multiplier: '0.6', effective_rate_multiplier: '0.4', description: null },
        { id: 3, name: 'Unknown', rate_multiplier: null },
        { id: 4, name: 'Invalid', rate_multiplier: -2 },
      ] })
      if (url.includes('/keys?')) return json({ data: [1, 2, 3, 4].map(group_id => ({ group_id, key: `fixture-${group_id}` })) })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'gpt-fixture' }] })
      throw new Error('Unexpected request')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const result = await client.discoverModels()
    expect(result.groups).toEqual([
      { groupId: '1', groupName: 'Economy', protocol: 'openai', protocolSource: 'openai-default', description: 'Platform supplied\nDetails', rateMultiplier: 0 },
      { groupId: '2', groupName: 'Pro', protocol: 'openai', protocolSource: 'openai-default', rateMultiplier: 0.4 },
      { groupId: '3', groupName: 'Unknown', protocol: 'openai', protocolSource: 'openai-default' }, { groupId: '4', groupName: 'Invalid', protocol: 'openai', protocolSource: 'openai-default' },
    ])
    const stored = [...secrets.values]
    fetcher.mockClear()
    const catalog = await client.groupCatalog()
    expect(catalog.groups).toEqual(result.groups)
    expect(catalog.routes[0]).toEqual({ providerId: 'zerowall-ai-cloud-1-responses', groupId: '1', modelId: 'gpt-fixture' })
    expect(JSON.stringify(catalog)).not.toContain('fixture-1')
    expect(fetcher).not.toHaveBeenCalled()
    expect([...secrets.values]).toEqual(stored)
    await client.logout()
    await expect(client.groupCatalog()).resolves.toEqual({ groups: [], routes: [] })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('uses the bundled models.dev reference only when the gateway omits capacity', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 1, name: 'Reference' }] })
      if (url.includes('/keys?')) return json({ data: [{ group_id: 1, key: 'fixture' }] })
      if (url.endsWith('/v1/models')) return json({ data: [
        { id: 'claude-sonnet-4-6' },
        { id: 'deepseek-v4-pro', context_window: 123456 },
        { id: 'llama-3.1-8b-instruct' },
        { id: 'private-model' },
      ] })
      throw new Error('Unexpected request')
    })
    const result = await new AiCloudClient({ secrets, fetch: fetcher }).discoverModels()
    expect(result.models.find(model => model.modelId === 'claude-sonnet-4-6')).toMatchObject({ contextWindow: 1_000_000, maxOutputTokens: 128_000, capacitySource: 'models-dev' })
    expect(result.models.find(model => model.modelId === 'deepseek-v4-pro')).toMatchObject({ contextWindow: 123456, maxOutputTokens: 393_216, capacitySource: 'gateway' })
    expect(result.models.find(model => model.modelId === 'llama-3.1-8b-instruct')).toMatchObject({ contextWindow: 16_384, maxOutputTokens: 16_384, capacitySource: 'models-dev' })
    expect(result.models.find(model => model.modelId === 'private-model')).not.toHaveProperty('contextWindow')
  })

  it('routes image protocol by explicit group type, independent of model names', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [
        { id: 1, name: 'route-one', type: 'gemini' },
        { id: 2, name: 'route-two', type: 'openai' },
      ] })
      if (url.includes('/keys?')) return json({ data: [{ group_id: 1, key: 'gemini-key' }, { group_id: 2, key: 'openai-key' }] })
      if (url.endsWith('/v1/models') && new Headers(init?.headers).get('authorization')?.endsWith('gemini-key')) return json({ data: [{ id: 'gpt-looking-image', type: 'image', modalities: ['IMAGE'] }] })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'gemini-looking-image', capability: 'image-generation', modalities: ['IMAGE'] }] })
      throw new Error('Unexpected request')
    })
    const result = await new AiCloudClient({ secrets, fetch: fetcher }).discoverModels()
    expect(result.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: '1', protocol: 'gemini', protocolSource: 'group-type' }),
      expect.objectContaining({ groupId: '2', protocol: 'openai', protocolSource: 'group-type' }),
    ]))
    expect(result.models.find(model => model.groupId === '1')).toMatchObject({ modelId: 'gpt-looking-image', capability: 'image-generation', imageProtocol: 'gemini' })
    expect(result.models.find(model => model.groupId === '2')).toMatchObject({ modelId: 'gemini-looking-image', capability: 'image-generation', imageProtocol: 'openai' })
  })

  it('uses native Gemini chat routes only for Gemini groups that are not image-generation groups', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [
        { id: 10, name: 'gemini分组', type: 'gemini' },
        { id: 11, name: 'Gemini 生图', type: 'gemini' },
      ] })
      if (url.includes('/keys?')) return json({ data: [{ group_id: 10, key: 'chat-key' }, { group_id: 11, key: 'image-key' }] })
      if (url.endsWith('/v1/models') && new Headers(init?.headers).get('authorization')?.endsWith('image-key')) {
        return json({ data: [{ id: 'gemini-4-argon-search', capabilities: ['text'] }] })
      }
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'gemini-4-argon-search' }] })
      throw new Error('Unexpected request')
    })
    const result = await new AiCloudClient({ secrets, fetch: fetcher }).discoverModels()
    expect(result.models.find(model => model.groupId === '10')).toMatchObject({
      providerId: 'zerowall-ai-cloud-10-gemini', modelId: 'gemini-4-argon-search',
    })
    expect(result.models.find(model => model.groupId === '10')).not.toHaveProperty('capability')
    expect(result.models.find(model => model.groupId === '11')).toMatchObject({
      providerId: 'zerowall-ai-cloud-11-completions', capability: 'image-generation', imageProtocol: 'gemini',
    })
    expect(result.groups?.find(group => group.groupId === '11')).toMatchObject({ imageCapability: true })
  })

  it('restores a Gemini image group as image generation when an older cache marks its model as chat', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: ['11'],
      groups: [{ groupId: '11', groupName: 'Gemini 生图', protocol: 'gemini', protocolSource: 'group-type' }],
      models: [{ providerId: 'zerowall-ai-cloud-11-gemini', groupId: '11', groupName: 'Gemini 生图', modelId: 'gemini-4-argon-search', baseUrl: 'https://code.aicodeme.xyz/v1', capability: 'chat' }],
    }))
    const fetcher = vi.fn<typeof fetch>(async () => json({ balance: 1, currency: 'CNY' }))
    const result = await new AiCloudClient({ secrets, fetch: fetcher }).current()
    expect(result.models.find(model => model.groupId === '11')).toMatchObject({
      providerId: 'zerowall-ai-cloud-11-completions', capability: 'image-generation', imageProtocol: 'gemini',
    })
  })

  it('restores the native Gemini route from saved group metadata without another login', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: ['10'],
      groups: [{ groupId: '10', groupName: 'gemini分组', protocol: 'gemini', protocolSource: 'group-type' }],
      models: [{ providerId: 'zerowall-ai-cloud-10-completions', groupId: '10', groupName: 'gemini分组', modelId: 'gemini-4-argon-search', baseUrl: 'https://code.aicodeme.xyz/v1' }],
    }))
    const fetcher = vi.fn<typeof fetch>()
    const catalog = await new AiCloudClient({ secrets, fetch: fetcher }).groupCatalog()
    expect(catalog.routes).toEqual([{ providerId: 'zerowall-ai-cloud-10-gemini', groupId: '10', modelId: 'gemini-4-argon-search' }])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads legacy group names without login restoration, discovery, or a made-up multiplier', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', models: [{ providerId: 'legacy', groupId: '7', groupName: 'Legacy', modelId: 'gpt-fixture' }], groupIds: ['7'] }))
    const fetcher = vi.fn<typeof fetch>()
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    await expect(client.groupCatalog()).resolves.toMatchObject({ groups: [{ groupId: '7', groupName: 'Legacy' }] })
    const cached = await client.cached()
    expect(cached.groups).toEqual((await client.groupCatalog()).groups)
    expect(cached.groups?.[0]?.rateMultiplier).toBeUndefined()
    expect(cached.models[0]).toMatchObject({ providerId: 'zerowall-ai-cloud-7-responses', baseUrl: 'https://code.aicodeme.xyz/v1' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('restores the Messages endpoint and only bound groups from a legacy mixed catalog', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl, email: 'fixture@example.test', accessToken: 'fixture', groupIds: ['3'], groups: [],
      models: ['3', '4'].map(groupId => ({
        providerId: 'zerowall-ai-cloud-' + groupId + '-completions', groupId, groupName: 'Group ' + groupId,
        modelId: 'anthropic/claude-fixture', baseUrl: baseUrl + '/v1',
      })),
    }))
    const account = await new AiCloudClient({ secrets }).cached()
    expect(account.groups?.map(group => group.groupId)).toEqual(['3'])
    expect(account.models[0]).toMatchObject({ providerId: 'zerowall-ai-cloud-3-messages', baseUrl })
    expect(account.models[1]?.stale).toBe(true)
  })

  it('coalesces model sync, reports partial failure with retained stale models and rejects a late response after logout', async () => {
    const secrets = new MemorySecrets()
    const previous = { providerId: 'zerowall-ai-cloud-2-completions', groupId: '2', groupName: 'Old', modelId: 'deepseek-old', baseUrl: 'https://code.aicodeme.xyz/v1' }
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', models: [previous], groupIds: ['2'] }))
    let delayed: ((value: Response) => void) | undefined
    let block = false
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 1, name: 'New', enabled: true }, { id: 2, name: 'Old', enabled: true }] })
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 1, key: 'one' }, { group_id: 2, key: 'two' }] } })
      if (url.endsWith('/v1/models')) {
        if (block) return new Promise<Response>(resolve => { delayed = resolve })
        if (new Headers(init?.headers).get('authorization')?.endsWith('two')) return json({ message: 'unavailable' }, 503)
        return json({ data: [{ id: 'gpt-6-fixture', context_window: 32000, max_output_tokens: 4000 }] })
      }
      throw new Error('Unexpected fixture endpoint')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const [a, b] = await Promise.all([client.discoverModels(), client.discoverModels()])
    expect(a).toEqual(b)
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/groups/available'))).toHaveLength(1)
    expect(a.modelSync).toMatchObject({ status: 'partial', groups: [{ status: 'succeeded', count: 1 }, { status: 'failed', count: 1, error: 'HTTP 503' }] })
    expect(a.models.find(model => model.groupId === '2')).toMatchObject({ ...previous, stale: true })
    expect(a.models.find(model => model.groupId === '1')).toMatchObject({ contextWindow: 32000, maxOutputTokens: 4000, capacitySource: 'gateway' })
    block = true
    const late = client.discoverModels(); const rejected = expect(late).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    await expect.poll(() => !!delayed).toBe(true)
    await client.logout(); delayed!(json({ data: [{ id: 'late' }] }))
    await rejected
    expect(secrets.values.has('zerowall.ai-cloud.session')).toBe(false)
  })
  it('preserves the successful group, never creates keys on retries and drops revoked groups', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl, email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: [], models: [],
    }))
    let failing = false
    let revoked = false
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [
        ...(!revoked ? [{ id: 1, name: 'Claude', enabled: true }] : []),
        { id: 2, name: 'Codex', enabled: true },
      ] })
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 1, key: 'one' }, { group_id: 2, key: 'two' }] } })
      if (url.endsWith('/v1/models')) {
        const second = new Headers(init?.headers).get('authorization')?.endsWith('two')
        if (second && failing) return json({ message: 'private failure details' }, 503)
        return json({ data: [{ id: second ? 'gpt-6-fixture' : 'claude-fixture' }] })
      }
      throw new Error('Unexpected endpoint')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const first = await client.discoverModels()
    failing = true
    const partial = await client.discoverModels()
    const lastSuccessAt = first.modelSync?.checkedAt
    expect(partial.modelSync?.groups[1]).toMatchObject({ status: 'failed', lastSuccessAt })
    expect((await client.groupCatalog()).routes.find(row => row.groupId === '2')).toMatchObject({ stale: true })
    fetcher.mockClear()
    const again = await client.discoverModels(true)
    expect(again.modelSync?.groups[0]).toEqual(partial.modelSync?.groups[0])
    expect(again.modelSync?.groups[1]).toMatchObject({ status: 'failed', lastSuccessAt })
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/v1/models'))).toHaveLength(1)
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
    expect(JSON.stringify(again)).not.toContain('private failure details')
    failing = false
    revoked = true
    const restored = await client.discoverModels(true)
    expect(restored.modelSync?.status).toBe('succeeded')
    expect(restored.models.map(row => row.groupId)).toEqual(['2'])
    expect(secrets.values.has('zerowall.ai-cloud.group.1')).toBe(false)
    expect(restored.models.some(row => row.stale)).toBe(false)
    fetcher.mockClear()
    await client.discoverModels(true)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not repeat a key creation with unknown outcome during failed-only discovery', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: [], models: [],
    }))
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input)
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 1, name: 'A', enabled: true }] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error('Timeout')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    expect((await client.discoverModels()).modelSync?.status).toBe('failed')
    const result = await client.discoverModels(true)
    expect(result.modelSync?.groups[0]?.error).toBe('GROUP_KEY_REQUIRED')
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('payment'))).toBe(false)
  })

  it('uses the same normalized email, gateway and exact password for verification and registration', async () => {
    const secrets = new MemorySecrets()
    let issuedEmail = ''
    let issuedGateway = ''
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input))
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      if (url.pathname.endsWith('/settings/public')) return json({ data: { registration_enabled: true, email_verify_enabled: true } })
      if (url.pathname.endsWith('/auth/send-verify-code')) {
        issuedEmail = body.email
        issuedGateway = url.origin
        return json({ data: { countdown: 45 } })
      }
      if (url.pathname.endsWith('/auth/register')) {
        expect(url.origin).toBe(issuedGateway)
        expect(body).toEqual({ email: issuedEmail, password: ' password with spaces ', verify_code: '012345', project_code: 'zerowallscience' })
        return json({ data: { access_token: 'test-token' } })
      }
      if (url.pathname.endsWith('/auth/me')) return json({ data: { balance: 1 } })
      throw new Error('No model catalog in this fixture')
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz'] })
    const sent = await client.sendCode({ email: ' User@Example.COM ', gatewayBaseUrl: 'https://code.aicodeme.xyz' })
    expect(sent.countdown).toBe(45)
    const account = await client.register({ email: 'USER@example.com', password: ' password with spaces ', verificationCode: '012345', gatewayBaseUrl: sent.gatewayBaseUrl })
    expect(account).toMatchObject({ status: 'signedIn', email: 'user@example.com', gatewayBaseUrl: sent.gatewayBaseUrl })
  })

  it('does not fail over or change credentials after reset email failure', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('existing', 'preserved')
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('fetch failed'))
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz'] })
    await expect(client.forgotPassword({ email: 'user@example.com', gatewayBaseUrl: 'https://code.aicodeme.xyz' })).rejects.toThrow('fetch failed')
    expect(fetcher).toHaveBeenCalledOnce()
    expect([...secrets.values]).toEqual([['existing', 'preserved']])
    await expect(client.forgotPassword({ email: 'user@example.com', gatewayBaseUrl: 'https://untrusted.example' })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it.each(['turnstile_enabled', 'tencent_captcha_enabled', 'aliyun_captcha_enabled'])('honors the Sub2API captcha flag %s', async (flag) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ data: { registration_enabled: true, email_verify_enabled: true, password_reset_enabled: true, [flag]: true } }))
    const client = new AiCloudClient({ secrets: new MemorySecrets(), fetch: fetcher })
    await expect(client.publicConfig()).resolves.toMatchObject({ captchaEnabled: true, passwordResetEnabled: true })
    fetcher.mockResolvedValue(json({ data: { registration_enabled: true, email_verify_enabled: true, [flag]: true } }))
    await expect(client.register({ email: 'user@example.com', password: 'password', verificationCode: '012345' })).rejects.toThrow('native registration is not available')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('normalizes the email and keeps verification requests on the selected gateway', async () => {
    const secrets = new MemorySecrets()
    const calls: Array<{ url: string; body?: string }> = []
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : undefined })
      if (String(input).endsWith('/auth/send-verify-code')) return json({ data: { countdown: 60 } })
      if (String(input).endsWith('/auth/forgot-password')) return json({ data: { message: 'sent' } })
      throw new Error(`Unexpected request: ${String(input)}`)
    }
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz'] })

    await expect(client.sendCode({ email: ' User@Example.COM ', gatewayBaseUrl: 'https://code.aicodeme.xyz' })).resolves.toEqual({ countdown: 60, gatewayBaseUrl: 'https://code.aicodeme.xyz' })
    await expect(client.forgotPassword({ email: ' User@Example.COM ', gatewayBaseUrl: 'https://code.aicodeme.xyz' })).resolves.toBeUndefined()
    expect(calls).toEqual([
      expect.objectContaining({ url: 'https://code.aicodeme.xyz/api/v1/auth/send-verify-code', body: JSON.stringify({ email: 'user@example.com' }) }),
      expect.objectContaining({ url: 'https://code.aicodeme.xyz/api/v1/auth/forgot-password', body: JSON.stringify({ email: 'user@example.com' }) }),
    ])
  })

  it('does not replay a one-time registration code through another gateway', async () => {
    const secrets = new MemorySecrets()
    const calls: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('/settings/public')) return json({ data: { registration_enabled: true, email_verify_enabled: true, invitation_code_enabled: false, turnstile_enabled: false } })
      if (url.endsWith('/auth/register')) return json({ message: 'invalid or expired verification code' }, 400)
      throw new Error(`Unexpected request: ${url}`)
    }
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz'] })
    await expect(client.register({ email: 'user@example.com', password: 'secret-123', verificationCode: '123456', gatewayBaseUrl: 'https://code.aicodeme.xyz' })).rejects.toThrow(/invalid or expired/)
    expect(calls.filter(url => url.endsWith('/auth/register'))).toEqual(['https://code.aicodeme.xyz/api/v1/auth/register'])
  })
  it('discovers groups when the gateway returns an array in data', async () => {
    const secrets = new MemorySecrets()
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 12.5, currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ code: 0, data: [{ id: 3, name: 'research', status: 'active' }] })
      if (url.includes('/keys?')) return json({ code: 0, data: { items: [{ group_id: 3, key: 'group-key', status: 'active' }] } })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'science-model' }] })
      throw new Error(`Unexpected request: ${url} ${init?.method ?? 'GET'}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const account = await client.login({ email: 'research@example.com', password: 'not-a-real-password' })

    expect(account.models).toEqual([expect.objectContaining({ groupId: '3', modelId: 'science-model' })])
    expect(await secrets.get('zerowall.ai-cloud.group.3')).toBe('group-key')
  })

  it('discovers the exact ZeroWall Science free group, reuses keys, and creates a missing key once', async () => {
    const secrets = new MemorySecrets()
    let created = 0
    let generated = ''
    const calls: Array<{ url: string; authorization?: string; body?: string }> = []
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, authorization: headers.get('authorization') ?? undefined, body: typeof init?.body === 'string' ? init.body : undefined })
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/groups/available')) return json({ data: [
        { id: 41, name: 'zerowallscience免费分组', enabled: true },
        { id: 42, name: 'Existing group', enabled: true },
      ] })
      if (url.includes('/keys?')) return json({ data: { items: [
        { id: 1, name: 'ZeroWall Science', group_id: 42, key: 'existing-group-key' },
        // A legacy name-only key must not be guessed as group 41.
        { id: 2, name: 'ZeroWall Science', key: 'legacy-name-only-key' },
        ...(generated ? [{ id: 3, name: 'ZeroWall Science', group_id: 41, key: generated }] : []),
      ] } })
      if (url.endsWith('/keys')) {
        ++created
        const payload = JSON.parse(String(init?.body))
        expect(payload).toEqual({ name: 'ZeroWall Science', group_id: 41 })
        generated = 'created-group-key'
        return json({ data: { key: generated } })
      }
      if (url.endsWith('/v1/models')) {
        const authorization = headers.get('authorization')
        if (authorization === 'Bearer created-group-key') return json({ data: [{ id: 'free-model' }] })
        if (authorization === 'Bearer existing-group-key') return json({ data: [{ id: 'existing-model' }] })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const first = await client.login({ email: 'science@example.com', password: 'test-password' })
    expect(first.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: '41', groupName: 'zerowallscience免费分组' }),
    ]))
    expect(first.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: '41', groupName: 'zerowallscience免费分组', modelId: 'free-model' }),
      expect.objectContaining({ groupId: '42', modelId: 'existing-model' }),
    ]))
    expect(secrets.values.get('zerowall.ai-cloud.group.41')).toBe('created-group-key')
    expect(secrets.values.get('zerowall.ai-cloud.group.42')).toBe('existing-group-key')
    expect(calls.find(call => call.url.endsWith('/v1/models') && call.authorization === 'Bearer created-group-key')).toBeDefined()
    expect(calls.find(call => call.url.endsWith('/v1/models') && call.authorization === 'Bearer existing-group-key')).toBeDefined()
    expect(created).toBe(1)

    const second = await client.discoverModels()
    expect(second.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: '41', groupName: 'zerowallscience免费分组' }),
    ]))
    expect(created).toBe(1)
  })

  it('removes old group keys when switching accounts before the new catalog is discovered', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'old@example.com', accessToken: 'old-token',
      balance: 1, currency: 'CNY', models: [], groupIds: ['41'],
    }))
    secrets.values.set('zerowall.ai-cloud.group.41', 'old-account-key')
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'new-token', user: { id: 2 } } })
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true, bases: ['https://code.aicodeme.xyz'] })

    await client.login({ email: 'new@example.com', password: 'new-password' })

    expect(secrets.values.has('zerowall.ai-cloud.group.41')).toBe(false)
    expect(JSON.parse(secrets.values.get('zerowall.ai-cloud.session')!).email).toBe('new@example.com')
  })

  it('keeps the Anthropic route at the gateway root because the SDK appends /v1/messages', async () => {
    const secrets = new MemorySecrets()
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 1, currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 4, name: 'Claude', enabled: true }] })
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 4, key: 'group-key' }] } })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'claude-sonnet-4' }, { id: 'gpt-5.6-sol' }] })
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://hkcode.aicodeme.xyz'] })
    const account = await client.login({ email: 'claude@example.com', password: 'test-password' })
    expect(account.models).toEqual([
      { providerId: 'zerowall-ai-cloud-4-messages', groupId: '4', groupName: 'Claude', modelId: 'claude-sonnet-4', baseUrl: 'https://hkcode.aicodeme.xyz', contextWindow: 200_000, maxOutputTokens: 64_000, capacitySource: 'models-dev' },
      { providerId: 'zerowall-ai-cloud-4-responses', groupId: '4', groupName: 'Claude', modelId: 'gpt-5.6-sol', baseUrl: 'https://hkcode.aicodeme.xyz/v1', contextWindow: 1_050_000, maxOutputTokens: 128_000, capacitySource: 'models-dev' },
    ])
  })

  it('keeps tokens in the secret broker and returns only managed model metadata', async () => {
    const secrets = new MemorySecrets()
    const calls: Array<{ url: string; authorization?: string; body?: string }> = []
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, ...(headers.get('authorization') === null ? {} : { authorization: headers.get('authorization')! }), ...(typeof init?.body === 'string' ? { body: init.body } : {}) })
      if (url.endsWith('/api/v1/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/api/v1/auth/me')) return json({ data: { user: { balance: '18.5', currency: 'CNY' } } })
      if (url.endsWith('/api/v1/groups/available')) return json({ data: { items: [{ id: 2, name: 'Research models', enabled: true }] } })
      if (url.includes('/api/v1/keys?page=')) return json({ data: { items: [] } })
      if (url.endsWith('/api/v1/keys')) return json({ data: { key: 'group-api-key' } })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'deepseek-v4-flash' }, { id: 'kimi-k3' }] })
      throw new Error(`unexpected request ${url}`)
    }
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })
    const signedIn = await client.login({ email: 'researcher@example.com', password: 'test-password' })
    expect(signedIn).toEqual(expect.objectContaining({ status: 'signedIn', email: 'researcher@example.com', balance: 18.5 }))
    expect(await client.savedLogin()).toEqual({ email: 'researcher@example.com', baseUrl: 'https://code.aicodeme.xyz', rememberPassword: true })
    expect(JSON.stringify(signedIn)).not.toContain('session-token')
    expect(secrets.values.get('zerowall.ai-cloud.session')).toContain('session-token')
    expect(secrets.values.get('zerowall.ai-cloud.login')).toContain('test-password')

    const discovered = await client.discoverModels()
    expect(discovered.models).toEqual([
      { providerId: 'zerowall-ai-cloud-2-completions', groupId: '2', groupName: 'Research models', modelId: 'deepseek-v4-flash', baseUrl: 'https://code.aicodeme.xyz/v1', contextWindow: 1_048_576, maxOutputTokens: 393_216, capacitySource: 'models-dev' },
      { providerId: 'zerowall-ai-cloud-2-completions', groupId: '2', groupName: 'Research models', modelId: 'kimi-k3', baseUrl: 'https://code.aicodeme.xyz/v1', contextWindow: 1_048_576, maxOutputTokens: 1_048_576, capacitySource: 'models-dev' },
    ])
    expect(JSON.stringify(discovered)).not.toContain('group-api-key')
    expect(secrets.values.get('zerowall.ai-cloud.group.2')).toBe('group-api-key')
    expect(calls.find((call) => call.url.endsWith('/v1/models'))?.authorization).toBe('Bearer group-api-key')

    await client.logout()
    expect(secrets.values.has('zerowall.ai-cloud.session')).toBe(false)
    expect(secrets.values.get('zerowall.ai-cloud.login')).toContain('test-password')
    await expect(client.current()).resolves.toEqual(expect.objectContaining({ status: 'signedOut' }))
  })

  it('removes saved credentials when rememberPassword is disabled', async () => {
    const secrets = new MemorySecrets()
    const fetcher: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 1 } })
      throw new Error(`unexpected request ${url}`)
    }
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })
    await client.login({ email: 'no-save@example.com', password: 'password', rememberPassword: false })
    expect(secrets.values.has('zerowall.ai-cloud.login')).toBe(false)
  })

  it('keeps last-known models for one timed-out group while refreshing the remaining catalog', async () => {
    const secrets = new MemorySecrets()
    let refresh = false
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input)
      const authorization = new Headers(init?.headers).get('authorization')
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'session-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 1, currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ data: [
        { id: 1, name: 'Fast', enabled: true }, { id: 2, name: 'Slow', enabled: true },
      ] })
      if (url.includes('/keys?')) return json({ data: { items: [
        { group_id: 1, key: 'group-one' }, { group_id: 2, key: 'group-two' },
      ] } })
      if (url.endsWith('/v1/models') && authorization === 'Bearer group-one') {
        return json({ data: [{ id: refresh ? 'fresh-model' : 'first-model' }] })
      }
      if (url.endsWith('/v1/models') && authorization === 'Bearer group-two') {
        if (refresh) throw new Error('signal timed out')
        return json({ data: [{ id: 'retained-model' }] })
      }
      throw new Error(`unexpected request ${url}`)
    }
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    await expect(client.login({ email: 'researcher@example.com', password: 'test-password' })).resolves.toMatchObject({
      models: [
        expect.objectContaining({ groupId: '1', modelId: 'first-model' }),
        expect.objectContaining({ groupId: '2', modelId: 'retained-model' }),
      ],
    })
    refresh = true

    await expect(client.discoverModels()).resolves.toMatchObject({
      models: [
        expect.objectContaining({ groupId: '1', modelId: 'fresh-model' }),
        expect.objectContaining({ groupId: '2', modelId: 'retained-model' }),
      ],
    })
    expect(await secrets.get('zerowall.ai-cloud.group.2')).toBe('group-two')
  })

  it('restores a saved login on startup and automatically discovers models', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    }))
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/auth/login')) {
        expect(init?.body).toBe(JSON.stringify({ email: 'saved@example.com', password: 'saved-password' }))
        return json({ data: { access_token: 'restored-token' } })
      }
      if (url.endsWith('/auth/me')) return json({ data: { balance: 9, currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 7, name: 'zerowallscience免费分组', enabled: true }] })
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 7, key: 'saved-group-key' }] } })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'deepseek-chat' }] })
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    await expect(client.current()).resolves.toEqual(expect.objectContaining({
      status: 'signedIn', email: 'saved@example.com', groups: [expect.objectContaining({ groupName: 'zerowallscience免费分组' })], models: [expect.objectContaining({ modelId: 'deepseek-chat', groupName: 'zerowallscience免费分组' })],
    }))
    expect(secrets.values.get('zerowall.ai-cloud.session')).toContain('restored-token')
    expect(secrets.values.get('zerowall.ai-cloud.group.7')).toBe('saved-group-key')
  })

  it('coalesces concurrent current calls while restoring a saved login', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'local-fixture@example.invalid', password: 'local-only-fixture',
    }))
    let finishLogin: ((response: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return new Promise<Response>(resolve => { finishLogin = resolve })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 9, currency: 'CNY' } })
      if (url.endsWith('/groups/available')) return json({ data: [] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error(`Unexpected fixture endpoint: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const first = client.current()
    await expect.poll(() => finishLogin !== undefined).toBe(true)
    const second = client.current()
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/auth/login'))).toHaveLength(1)

    finishLogin!(json({ data: { access_token: 'local-only-session-fixture' } }))
    const [a, b] = await Promise.all([first, second])
    expect(a).toEqual(b)
    expect(a).toMatchObject({ status: 'signedIn', email: 'local-fixture@example.invalid' })
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/groups/available'))).toHaveLength(1)
    expect(fetcher.mock.calls.filter(([input]) => String(input).includes('/keys?'))).toHaveLength(1)
  })

  it('does not restore a saved login after logout invalidates an in-flight current call', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'local-fixture@example.invalid', password: 'local-only-fixture',
    }))
    let finishLogin: ((response: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/auth/login')) return new Promise<Response>(resolve => { finishLogin = resolve })
      throw new Error(`Unexpected fixture endpoint: ${String(input)}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const current = client.current()
    await expect.poll(() => finishLogin !== undefined).toBe(true)
    await client.logout()
    finishLogin!(json({ data: { access_token: 'local-only-session-fixture' } }))

    await expect(current).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    expect(secrets.values.has('zerowall.ai-cloud.session')).toBe(false)
    expect(secrets.values.get('zerowall.ai-cloud.manual-signout')).toBe('1')
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/auth/login'))).toHaveLength(1)
  })

  it('does not let an older automatic restore overwrite a newer explicit login', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'restore-fixture@example.invalid', password: 'restore-fixture',
    }))
    let finishRestore: ((response: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { email?: string } : undefined
      if (url.endsWith('/auth/login') && body?.email === 'restore-fixture@example.invalid') {
        return new Promise<Response>(resolve => { finishRestore = resolve })
      }
      if (url.endsWith('/auth/login') && body?.email === 'manual-fixture@example.invalid') {
        return json({ data: { access_token: 'manual-session-fixture' } })
      }
      if (url.endsWith('/auth/me')) return json({ data: { balance: 3 } })
      if (url.endsWith('/groups/available')) return json({ data: [] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error(`Unexpected fixture endpoint: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const restore = client.current()
    await expect.poll(() => finishRestore !== undefined).toBe(true)
    const explicitLogin = client.login({ email: 'manual-fixture@example.invalid', password: 'manual-fixture' })
    await expect(explicitLogin).resolves.toMatchObject({ status: 'signedIn', email: 'manual-fixture@example.invalid' })
    finishRestore!(json({ data: { access_token: 'restore-session-fixture' } }))

    await expect(restore).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    await expect(client.current()).resolves.toMatchObject({ status: 'signedIn', email: 'manual-fixture@example.invalid' })
    const stored = JSON.parse(secrets.values.get('zerowall.ai-cloud.session')!) as { email: string; accessToken: string }
    expect(stored).toMatchObject({ email: 'manual-fixture@example.invalid', accessToken: 'manual-session-fixture' })
  })

  it('waits for an explicit login before current reads a missing session', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'old-fixture@example.invalid', password: 'old-fixture',
    }))
    let finishLogin: ((response: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { email?: string } : undefined
      if (url.endsWith('/auth/login') && body?.email === 'new-fixture@example.invalid') {
        return new Promise<Response>(resolve => { finishLogin = resolve })
      }
      if (url.endsWith('/auth/login')) throw new Error('Unexpected automatic restore login')
      if (url.endsWith('/auth/me')) return json({ data: { balance: 3 } })
      if (url.endsWith('/groups/available')) return json({ data: [] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error(`Unexpected fixture endpoint: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    const login = client.login({ email: 'new-fixture@example.invalid', password: 'new-fixture' })
    await expect.poll(() => finishLogin !== undefined).toBe(true)
    const current = client.current()
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/auth/login'))).toHaveLength(1)
    finishLogin!(json({ data: { access_token: 'new-session-fixture' } }))

    await expect(login).resolves.toMatchObject({ status: 'signedIn', email: 'new-fixture@example.invalid' })
    await expect(current).resolves.toMatchObject({ status: 'signedIn', email: 'new-fixture@example.invalid' })
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/auth/login'))).toHaveLength(1)
  })

  it('restores an existing account through its saved gateway before the new default', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    }))
    const calls: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = String(input)
      calls.push(url)
      if (!url.startsWith('https://code.aicodeme.xyz/')) throw new Error(`unexpected gateway ${url}`)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'restored-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 9 } })
      if (url.endsWith('/groups/available')) return json({ data: [] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error(`Unexpected request: ${url}`)
    }
    const client = new AiCloudClient({
      secrets, fetch: fetcher,
      bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz', 'https://code.aicodeme.cn'],
    })

    await expect(client.current()).resolves.toEqual(expect.objectContaining({
      status: 'signedIn', gatewayBaseUrl: 'https://code.aicodeme.xyz',
    }))
    expect(calls[0]).toBe('https://code.aicodeme.xyz/api/v1/auth/login')
  })

  it('keeps the managed group key when switching regional gateways for one account', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    }))
    secrets.values.set('zerowall.ai-cloud.group.2', 'shared-group-key')
    const fetcher: typeof fetch = async (input) => {
      const url = String(input)
      if (!url.startsWith('https://hkcode.aicodeme.xyz/')) throw new Error(`unexpected gateway ${url}`)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'new-token' } })
      if (url.endsWith('/auth/me')) return json({ data: { balance: 2 } })
      if (url.endsWith('/groups/available')) return json({ data: [{ id: 2, name: 'Research', enabled: true }] })
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 2, key: 'shared-group-key' }] } })
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'gpt-5.6' }] })
      throw new Error(`Unexpected request: ${url}`)
    }
    const client = new AiCloudClient({
      secrets, fetch: fetcher,
      bases: ['https://hkcode.aicodeme.xyz', 'https://code.aicodeme.xyz'],
    })

    await expect(client.selectGateway('https://hkcode.aicodeme.xyz')).resolves.toEqual(expect.objectContaining({
      status: 'signedIn', gatewayBaseUrl: 'https://hkcode.aicodeme.xyz',
    }))
    expect(secrets.values.get('zerowall.ai-cloud.group.2')).toBe('shared-group-key')
    expect(secrets.values.get('zerowall.ai-cloud.preferred-base')).toBe('https://hkcode.aicodeme.xyz')
  })

  it('does not mutate the active account when gateway authentication fails', async () => {
    const secrets = new MemorySecrets()
    const login = JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password' })
    const session = JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', accessToken: 'old-token', balance: 8, currency: 'CNY', models: [], groupIds: [] })
    secrets.values.set('zerowall.ai-cloud.login', login)
    secrets.values.set('zerowall.ai-cloud.session', session)
    secrets.values.set('zerowall.ai-cloud.preferred-base', 'https://code.aicodeme.xyz')
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz', 'https://hkcode.aicodeme.xyz'],
      fetch: async input => String(input).startsWith('https://hkcode.aicodeme.xyz/') ? json({ message: 'invalid credentials' }, 401) : json({}),
    })

    await expect(client.selectGateway('https://hkcode.aicodeme.xyz')).rejects.toThrow()
    expect(secrets.values.get('zerowall.ai-cloud.login')).toBe(login)
    expect(secrets.values.get('zerowall.ai-cloud.session')).toBe(session)
    expect(secrets.values.get('zerowall.ai-cloud.preferred-base')).toBe('https://code.aicodeme.xyz')
  })

  it('re-authenticates once after a restored session is rejected', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', accessToken: 'expired',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    }))
    let meCalls = 0
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return ++meCalls === 1 ? json({ message: 'expired' }, 401) : json({ data: { balance: 4 } })
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'renewed' } })
      if (url.endsWith('/groups/available')) return json({ data: [] })
      if (url.includes('/keys?')) return json({ data: { items: [] } })
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    await expect(client.current()).resolves.toEqual(expect.objectContaining({ status: 'signedIn', email: 'saved@example.com' }))
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/auth/login'))).toHaveLength(1)
    expect(secrets.values.get('zerowall.ai-cloud.session')).toContain('renewed')
  })

  it('keeps an invalid saved password so explicit relogin can retry it', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'wrong-password',
    }))
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz'], fetch: async () => json({ message: 'invalid credentials' }, 401),
    })

    const rejected = await client.current()
    expect(rejected).toEqual(expect.objectContaining({ status: 'authExpired' }))
    expect(rejected.autoLoginRetryable).not.toBe(true)
    expect(secrets.values.has('zerowall.ai-cloud.login')).toBe(true)
  })

  it.each([400, 401, 403])('requires an explicit retry after a saved password rejection (HTTP %d), including after restart', async status => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl, email: 'test@example.com', password: 'fixture' }))
    const fetcher = vi.fn<typeof fetch>(async () => json({}, status))
    const options = { secrets, fetch: fetcher, bases: [baseUrl], deferSync: true }
    const first = new AiCloudClient(options)
    expect((await first.current()).status).toBe('authExpired')
    const restored = new AiCloudClient(options)
    expect((await restored.current()).status).toBe('authExpired')
    expect(fetcher).toHaveBeenCalledOnce()
    fetcher.mockResolvedValueOnce(json({ data: { access_token: 'renewed-login' } }))
    expect((await restored.relogin()).status).toBe('signedIn')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('refuses to restore a different saved identity when the active session expires', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl, email: 'first@example.com', accessToken: 'old', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl, email: 'second@example.com', password: 'fixture' }))
    const fetcher = vi.fn<typeof fetch>(async () => json({}, 401))
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    expect((await client.current()).status).toBe('authExpired')
    expect((await client.current()).status).toBe('authExpired')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(String(fetcher.mock.calls[0]?.[0])).toMatch(/auth\/me$/u)
  })

  it('discards an outstanding order verification on logout without another request', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl, email: 'test@example.com', accessToken: 'old', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    let release!: (value: Response) => void
    const response = new Promise<Response>(resolve => { release = resolve })
    const fetcher = vi.fn<typeof fetch>(() => response)
    const client = new AiCloudClient({ secrets, fetch: fetcher })
    const check = expect(client.verifyOrder({ outTradeNo: 'fixture' })).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    await client.logout()
    release(json({ data: { status: 'completed' } }))
    await check
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('blocks creation and discovery while a different account is signing in', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl, email: 'first@example.com', accessToken: 'old', balance: 1, currency: 'CNY', models: [], groupIds: [] }))
    let release!: (value: Response) => void
    const response = new Promise<Response>(resolve => { release = resolve })
    const fetcher = vi.fn<typeof fetch>(() => response)
    const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
    const login = client.login({ email: 'second@example.com', password: 'fixture' })
    await expect(client.createOrder({ amount: 50, paymentType: 'alipay' })).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    await expect(client.discoverModels()).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    release(json({ data: { access_token: 'new' } }))
    expect((await login).email).toBe('second@example.com')
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('relogs in with the saved credentials and clears the manual sign-out marker', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    }))
    secrets.values.set('zerowall.ai-cloud.manual-signout', '1')
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz'], fetch: async input => {
        if (String(input).endsWith('/auth/login')) return json({ data: { access_token: 'relogin-token' } })
        if (String(input).endsWith('/auth/me')) return json({ data: { balance: 4, currency: 'CNY' } })
        if (String(input).endsWith('/groups/available')) return json({ data: [{ id: 25, name: 'Claude', enabled: true }] })
        if (String(input).includes('/keys?')) return json({ data: { items: [{ group_id: 25, key: 'local-test-key' }] } })
        if (String(input).endsWith('/v1/models')) return json({ data: [{ id: 'claude-opus-4-6' }] })
        throw new Error('Unexpected relogin test endpoint')
      },
    })
    await expect(client.relogin()).resolves.toMatchObject({ status: 'signedIn', email: 'saved@example.com',
      models: [expect.objectContaining({ modelId: 'claude-opus-4-6', providerId: 'zerowall-ai-cloud-25-messages' })], modelSync: { status: 'succeeded' } })
    expect(secrets.values.has('zerowall.ai-cloud.manual-signout')).toBe(false)
    expect(secrets.values.get('zerowall.ai-cloud.session')).toContain('relogin-token')
  })

  it('fails clearly when relogin has no saved credentials', async () => {
    const client = new AiCloudClient({ secrets: new MemorySecrets(), bases: ['https://code.aicodeme.xyz'], fetch: async () => json({ data: {} }) })
    await expect(client.relogin()).rejects.toThrow('Saved AI Cloud login is unavailable or expired.')
  })

  it.each(['directory', 'group'] as const)('retains the exact same-account catalog when relogin %s requests fail', async failurePoint => {
    const secrets = new MemorySecrets()
    const model = { providerId: 'zerowall-ai-cloud-25-messages', groupId: '25', groupName: 'Claude',
      modelId: 'claude-opus-4-6', baseUrl: 'https://code.aicodeme.xyz', contextWindow: 200000, maxOutputTokens: 64000 }
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com',
      accessToken: 'old-token', balance: 31, currency: 'USD', models: [model], groupIds: ['25'] }))
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'local-only' }))
    const client = new AiCloudClient({ secrets, bases: ['https://code.aicodeme.xyz'], fetch: async input => {
      const url = String(input)
      if (url.endsWith('/auth/login')) return json({ data: { access_token: 'new-token' } })
      if (url.endsWith('/auth/me')) throw new Error('billing offline')
      if (url.endsWith('/groups/available')) {
        if (failurePoint === 'directory') throw new Error('offline')
        return json({ data: [{ id: 25, name: 'Claude', enabled: true }] })
      }
      if (url.includes('/keys?')) return json({ data: { items: [{ group_id: 25, key: 'local-test-key' }] } })
      if (url.endsWith('/v1/models')) throw new Error('offline')
      throw new Error('Unexpected test endpoint')
    } })
    await expect(client.relogin()).resolves.toMatchObject({ status: 'signedIn', balance: 31, currency: 'USD', balanceFreshness: 'stale', models: [{ ...model, stale: true }], modelSync: { status: 'failed' } })
    expect(JSON.parse(secrets.values.get('zerowall.ai-cloud.session')!).models).toEqual([{ ...model, stale: true }])
  })

  it('never retains another account catalog after an explicit identity change and catalog outage', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'old@example.com',
      accessToken: 'old-token', balance: 1, currency: 'CNY', models: [{ providerId: 'old', groupId: '7', groupName: 'Private', modelId: 'private-old-model', baseUrl: 'https://code.aicodeme.xyz' }], groupIds: ['7'] }))
    const client = new AiCloudClient({ secrets, bases: ['https://code.aicodeme.xyz'], fetch: async input => {
      if (String(input).endsWith('/auth/login')) return json({ data: { access_token: 'new-token' } })
      if (String(input).endsWith('/auth/me')) return json({ data: { balance: 2 } })
      throw new Error('offline')
    } })
    await expect(client.login({ email: 'new@example.com', password: 'local-only' })).resolves.toMatchObject({ email: 'new@example.com', models: [], modelSync: { status: 'failed' } })
  })

  it('retries a transient saved-login failure on the next current call and respects logout afterward', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.login', JSON.stringify({ baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'local-only' }))
    let online = false, logins = 0
    const client = new AiCloudClient({ secrets, bases: ['https://code.aicodeme.xyz'], fetch: async input => {
      if (String(input).endsWith('/auth/login')) { ++logins; if (!online) throw new Error('offline'); return json({ data: { access_token: 'new-token' } }) }
      if (String(input).endsWith('/auth/me')) return json({ data: { balance: 3 } })
      if (String(input).endsWith('/groups/available')) return json({ data: [] })
      if (String(input).includes('/keys?')) return json({ data: { items: [] } })
      throw new Error('Unexpected test endpoint')
    } })
    await expect(client.current()).resolves.toMatchObject({ status: 'signedOut', autoLoginRetryable: true })
    online = true
    await expect(client.current()).resolves.toMatchObject({ status: 'signedIn', email: 'saved@example.com' })
    await client.logout()
    await expect(client.current()).resolves.toMatchObject({ status: 'signedOut' })
    expect(logins).toBe(2)
  })

  it('keeps saved credentials when automatic login is temporarily offline', async () => {
    const secrets = new MemorySecrets()
    const saved = JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', password: 'saved-password',
    })
    secrets.values.set('zerowall.ai-cloud.login', saved)
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz'], fetch: async () => { throw new Error('offline') },
    })

    await expect(client.current()).resolves.toEqual(expect.objectContaining({ status: 'signedOut' }))
    expect(secrets.values.get('zerowall.ai-cloud.login')).toBe(saved)
  })

  it('marks a rejected restored session expired and deletes it', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'expired@example.com', accessToken: 'expired',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    const client = new AiCloudClient({ secrets, bases: ['https://code.aicodeme.xyz'], fetch: async () => json({ message: 'expired' }, 401) })
    await expect(client.current()).resolves.toEqual(expect.objectContaining({ status: 'authExpired' }))
    expect(secrets.values.has('zerowall.ai-cloud.session')).toBe(false)
  })

  it('parses the live checkout methods and enforces the desktop minimum', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', accessToken: 'session-token',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz'], fetch: async (input) => {
        expect(String(input)).toContain('/api/v1/payment/checkout-info')
        return json({ data: {
          methods: {
            alipay: { payment_type: 'alipay', single_min: 0 },
            wxpay: { payment_type: 'wxpay', single_min: 0 },
          },
          global_min: 0,
          balance_disabled: false,
        } })
      },
    })

    await expect(client.checkoutInfo()).resolves.toEqual({
      enabled: true, minimumAmount: 10, paymentTypes: ['alipay', 'wxpay'],
    })
  })

  it('offers only supported, available payment methods without inventing missing channels', async () => {
    const secrets = new MemorySecrets()
    const baseUrl = 'https://code.aicodeme.xyz'
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl, email: 'saved@example.com', accessToken: 'session-token', models: [], groupIds: [],
    }))
    const methods = { alipay: { available: false, single_min: 500 }, wxpay_direct: { available: true, single_min: 20 }, stripe: { single_min: 50 } }
    const responses = [{ methods }, {}]
    const client = new AiCloudClient({ secrets, bases: [baseUrl], fetch: async () => json({ data: responses.shift() }) })
    await expect(client.checkoutInfo()).resolves.toMatchObject({ paymentTypes: ['wxpay_direct'], minimumAmount: 20 })
    await expect(client.checkoutInfo()).resolves.toMatchObject({ paymentTypes: [] })
  })

  it('accepts the live create-order envelope and nested order lists', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', accessToken: 'session-token',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/payment/orders')) return json({ data: {
        order_id: 950, amount: 10, pay_amount: 10, status: 'PENDING', payment_type: 'alipay',
        out_trade_no: 'sub2_test', qr_code: 'https://payment.example/qr/950',
      } })
      if (url.includes('/payment/orders/my')) return json({ data: { items: [{
        id: 950, pay_amount: 10, status: 'EXPIRED', payment_type: 'alipay', out_trade_no: 'sub2_test',
      }] } })
      throw new Error(`Unexpected request: ${url}`)
    })
    const client = new AiCloudClient({ secrets, fetch: fetcher, bases: ['https://code.aicodeme.xyz'] })

    await expect(client.createOrder({ amount: 10, paymentType: 'alipay' })).resolves.toEqual(expect.objectContaining({
      id: 950, amount: 10, status: 'PENDING', outTradeNo: 'sub2_test',
    }))
    await expect(client.listOrders()).resolves.toEqual([expect.objectContaining({ id: 950, amount: 10, status: 'EXPIRED' })])
  })

  it('drops unsafe payment URLs while preserving a valid order', async () => {
    const secrets = new MemorySecrets()
    secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
      baseUrl: 'https://code.aicodeme.xyz', email: 'saved@example.com', accessToken: 'session-token',
      balance: 1, currency: 'CNY', models: [], groupIds: [],
    }))
    const client = new AiCloudClient({
      secrets, bases: ['https://code.aicodeme.xyz'], fetch: async () => json({ data: {
        order: { id: 3, amount: 20, status: 'PENDING', payment_type: 'wxpay', payment_url: 'javascript:alert(1)' },
      } }),
    })

    await expect(client.getOrder({ orderId: 3 })).resolves.toEqual({
      id: 3, outTradeNo: '', status: 'PENDING', amount: 20, paymentType: 'wxpay',
    })
  })
})

it('checks mixed catalogs on restart with existing credentials and ignores disabled and duplicate routes', async () => {
  const secrets = new MemorySecrets()
  const baseUrl = 'https://code.aicodeme.xyz'
  secrets.values.set('zerowall.ai-cloud.session', JSON.stringify({
    baseUrl, email: 'test@example.com', accessToken: 'fixture', balance: 1, currency: 'CNY', groupIds: ['1', '4'], models: [],
  }))
  secrets.values.set('zerowall.ai-cloud.group.4', 'revoked')
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url.endsWith('/groups/available')) return json({ data: [
      { id: 1, name: 'Mixed', rate_multiplier: 0.3, effective_rate_multiplier: 0.001 },
      { id: 2, name: 'New' }, { id: 3, name: 'Unavailable', enabled: false }, { id: 4, name: 'Revoked' },
    ] })
    if (url.includes('/keys?')) return json({ data: [
      { group_id: 1, key: 'old', status: 'disabled' }, { group_id: 1, key: 'available' },
      { group_id: 4, key: 'revoked', status: 'revoked' },
    ] })
    if (url.endsWith('/v1/models') && new Headers(init?.headers).get('authorization') === 'Bearer available') return json({ data: [
      { id: 'codex-fixture' }, { id: 'codex-fixture' }, { id: 'openai/codex-fixture' }, { id: 'anthropic/claude-fixture' }, { id: 'other' },
      { id: 'gone', enabled: false }, { id: 'hidden', visible: false }, { id: 'foreign', group_id: 2 },
    ] })
    throw new Error('Unexpected request')
  })
  const client = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
  const catalog = await client.discoverModels(false, true)
  expect(catalog.groups?.[0]?.rateMultiplier).toBe(0.001)
  expect(secrets.values.has('zerowall.ai-cloud.group.4')).toBe(false)
  expect(catalog.models.map(row => [row.modelId, row.providerId])).toEqual([
    ['codex-fixture', 'zerowall-ai-cloud-1-responses'], ['openai/codex-fixture', 'zerowall-ai-cloud-1-responses'],
    ['anthropic/claude-fixture', 'zerowall-ai-cloud-1-messages'], ['other', 'zerowall-ai-cloud-1-completions'],
  ])
  expect(catalog.modelSync?.groups.map(row => [row.groupId, row.status, row.count])).toEqual([
    ['1', 'succeeded', 4], ['2', 'failed', 0], ['4', 'failed', 0],
  ])
  const restarted = new AiCloudClient({ secrets, fetch: fetcher, deferSync: true })
  expect((await restarted.groupCatalog()).routes.map(row => row.providerId)).toEqual(catalog.models.map(row => row.providerId))
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it('reserves usage and pricing for the active account without returning credentials to the renderer', async () => {
  const secrets = new MemorySecrets()
  const client = new AiCloudClient({ secrets, deferSync: true, fetch: async () =>
    json({ access_token: 'private-access-token', user: { id: 124 } }) })
  const account = await client.login({ email: 'user@example.test', password: 'fixture' })
  await expect(client.projectLogin('usage')).rejects.toThrow('DESKTOP_BROWSER_REQUIRED')
  const sink = { issue: vi.fn(async () => {}), reset: vi.fn() }
  const dispose = client.bindDesktopPages(sink)
  const first = await client.projectLogin('usage')
  const second = await client.projectLogin('pricing')
  expect(first.url).toBe(account.gatewayBaseUrl + '/usage')
  expect(second.url).toBe(account.gatewayBaseUrl + '/model-plaza?embedded=1')
  expect(first.proof).not.toBe(second.proof)
  expect(JSON.stringify([first, second])).not.toContain('private-access-token')
  expect(sink.issue).toHaveBeenCalledWith({ url: first.url, id: first.proof, token: 'private-access-token', userId: 124 })
  await client.logout()
  expect(sink.reset).toHaveBeenCalledOnce()
  await expect(client.projectLogin('usage')).rejects.toThrow()
  expect(sink.issue).toHaveBeenCalledTimes(2)
  dispose()
  expect(sink.reset).toHaveBeenCalledTimes(2)
})

it('rejects a queued account page after a login change', async () => {
  const client = new AiCloudClient({ secrets: new MemorySecrets(), deferSync: true,
    fetch: async () => json({ access_token: 'server-token', user: { id: 314 } }) })
  await client.login({ email: 'user@example.test', password: 'fixture' })
  let finish!: () => void
  const issue = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const reset = vi.fn()
  const dispose = client.bindDesktopPages({ issue, reset })
  const opening = client.projectLogin('pricing')
  await vi.waitFor(() => expect(issue).toHaveBeenCalledOnce())
  await client.relogin()
  finish()
  await expect(opening).rejects.toThrow('ACCOUNT_STATE_CHANGED')
  expect(reset).toHaveBeenCalledOnce()
  dispose()
})

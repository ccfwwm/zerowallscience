import { randomBytes } from 'node:crypto'
import type { ComputePreferences } from '../shared/compute.js'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { DshSecretStore } from '../../secrets/host/index.js'
import type {
  AiCloudAccountSnapshot, AiCloudCreateOrderRequest, AiCloudGateway, AiCloudGatewayProbe, AiCloudLoginRequest, AiCloudManagedModel,
  AiCloudCheckoutInfo, AiCloudGetOrderRequest, AiCloudPaymentOrder, AiCloudPublicConfig,
  AiCloudRegisterRequest, AiCloudSendCodeRequest, AiCloudSendCodeResult, AiCloudForgotPasswordRequest, AiCloudVerifyOrderRequest,
  AiCloudSavedLogin, AiCloudMediaModel, AiCloudGroup, AiCloudGroupCatalog, ImageProtocol, ImageProtocolSource,
} from '../shared/types.js'
import type {} from 'zod'
import { accountGroupCatalog, imageQualityChoices, managedChatProtocol, normalizeImageProtocol, uniqueMediaModels } from '../shared/types.js'
import { ModelMetadata } from './model-metadata.js'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
export { uniqueMediaModels } from '../shared/types.js'

export type {
  AiCloudAccountSnapshot, AiCloudCheckoutInfo, AiCloudCreateOrderRequest, AiCloudGateway, AiCloudGatewayProbe, AiCloudGetOrderRequest,
  AiCloudLoginRequest, AiCloudManagedModel, AiCloudPaymentOrder, AiCloudPublicConfig,
  AiCloudRegisterRequest, AiCloudSendCodeRequest, AiCloudVerifyOrderRequest,
  AiCloudSendCodeResult, AiCloudForgotPasswordRequest,
  AiCloudSavedLogin,
  AiCloudMediaModel,
} from '../shared/types.js'

const PRIMARY_BASE = 'https://code.aicodeme.xyz'
const DEFAULT_BASES = [PRIMARY_BASE, 'https://hkcode.aicodeme.xyz', 'https://code.aicodeme.cn'] as const
const SESSION_KEY = 'zerowall.ai-cloud.session'
const LOGIN_KEY = 'zerowall.ai-cloud.login'
const MANUAL_SIGNOUT_KEY = 'zerowall.ai-cloud.manual-signout'
const PREFERRED_BASE_KEY = 'zerowall.ai-cloud.preferred-base'
const KEY_PREFIX = 'zerowall.ai-cloud.group.'
const PROJECT_CALLBACKS = new Map([
  ['presenton', 'https://ppt.aicodeme.xyz/api/v1/auth/sub2api/callback'],
  ['canvas', 'https://canvas.aicodeme.xyz/api/studio/callback'],
  ['compainexus', 'https://comainexus.com/api/compai/auth/sub2api/callback'],
])
const KEYS_PATH = '/keys?page=1&page_size=1000&sort_by=created_at&sort_order=desc'

interface SessionLifetime {
  refreshToken?: string
  expiresAt?: number
}

function lifetimeOf(body: string): SessionLifetime {
  const data = envelope(body)
  const refreshToken = stringField(data, ['refresh_token'])
  const seconds = numberField(data, ['expires_in'])
  return {
    ...(refreshToken ? { refreshToken } : {}),
    ...(seconds && seconds > 0 ? { expiresAt: Date.now() + seconds * 1000 } : {}),
  }
}

// Legacy accounts only have an access token. Its timestamp schedules renewal,
// while the server authenticates every handoff and refresh.
function projectExpiry(account: StoredSession): number | undefined {
  if (account.expiresAt !== undefined) return account.expiresAt
  const payload = account.accessToken.split('.')[1]
  if (!payload) return undefined
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (isRecord(decoded) && typeof decoded.exp === 'number' && Number.isSafeInteger(decoded.exp)) return decoded.exp * 1000
  } catch (_error) {
    // Opaque access tokens carry no local schedule.
  }
  return undefined
}

interface StoredSession extends SessionLifetime {
  userId?: number
  baseUrl: string
  email: string
  accessToken: string
  balance: number
  balanceUpdatedAt?: string
  currency: string
  rechargeUrl?: string
  lowBalanceThreshold?: number
  models: AiCloudManagedModel[]
  groupIds: string[]
  groups?: AiCloudGroup[]
  modelSync?: AiCloudAccountSnapshot['modelSync']
  mediaModels?: AiCloudMediaModel[]
  mediaSync?: AiCloudAccountSnapshot['mediaSync']
  catalogSource?: AiCloudAccountSnapshot['catalogSource']
  credentialState?: AiCloudAccountSnapshot['credentialState']
  lastCatalogSyncAt?: string
  syncErrorCode?: string
}

interface StoredLogin {
  baseUrl: string
  email: string
  password: string
}

interface AvailableGroup { id: number; name: string; protocol: ImageProtocol; protocolSource: ImageProtocolSource; imageCapability?: boolean; platform?: string; description?: string; rateMultiplier?: number }
interface ExistingKey { groupId: number; key?: string; disabled: boolean }
type DiscoveryMode = 'sync' | 'check' | 'retry'

export interface AccountSecretStore {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

interface DesktopPageAccess {
  issue(grant: { id: string; url: string; userId: number; token: string }): Promise<void>
  reset(): void
}

export interface AiCloudClientOptions {
  /** The desktop returns after authentication and requests the catalog separately. */
  deferSync?: boolean
  metadata?: ModelMetadata
  secrets?: AccountSecretStore
  fetch?: typeof fetch
  bases?: string[]
}

export class AiCloudClient {
  private desktopPages: DesktopPageAccess | undefined
  private readonly deferSync: boolean
  private readonly metadata: ModelMetadata
  private identityRevision = 0
  private savedLoginRevision = 0
  private renewal: { revision: number; operation: Promise<StoredSession> } | undefined
  private secretWrites: Promise<unknown> = Promise.resolve()
  private readonly discoveredGroups = new Set<string>()
  private modelDiscovery: { key: string; mode: DiscoveryMode; operation: Promise<AiCloudAccountSnapshot> } | undefined
  private currentOperation: { revision: number; operation: Promise<AiCloudAccountSnapshot> } | undefined
  private identityAction: { revision: number; settled: Promise<void> } | undefined
  private readonly secrets: AccountSecretStore
  private readonly fetcher: typeof fetch
  private readonly bases: string[]

  constructor(options: AiCloudClientOptions = {}) {
    if (!options.secrets) throw new Error('AI Cloud requires a DSH credential store.')
    this.deferSync = options.deferSync === true
    this.secrets = options.secrets
    this.fetcher = options.fetch ?? fetch
    this.bases = options.bases ?? [...DEFAULT_BASES]
    this.metadata = options.metadata ?? new ModelMetadata()
  }

  /** Bind the private Desktop Host transport for the provider lifetime.
   * @param sink - IPC delivery to the parent process.
   * @returns Disposer that invalidates outstanding browser grants.
   */
  bindDesktopPages(sink: DesktopPageAccess): () => void {
    this.desktopPages = sink
    return () => {
      if (this.desktopPages !== sink) return
      this.desktopPages = undefined
      sink.reset()
    }
  }

  private beginIdentityChange(): number {
    this.desktopPages?.reset()
    return ++this.identityRevision
  }

  /** Generation for invalidating in-flight work when the active identity changes. */
  get revision(): number { return this.identityRevision }

  /** Reproject saved model capacities without authenticating or contacting the gateway. */
  async metadataSnapshot(): Promise<AiCloudAccountSnapshot | undefined> {
    const revision = this.identityRevision
    if (this.identityAction || await this.automaticLoginDisabled()) return undefined
    const session = await this.loadSession()
    return session === undefined || revision !== this.identityRevision ? undefined : snapshot(session, 'stale')
  }

  async gateways(): Promise<AiCloudGateway[]> {
    const preferred = await this.preferredBase()
    return this.bases.map((baseUrl) => ({
      baseUrl,
      label: gatewayLabel(baseUrl),
      preferred: baseUrl === preferred,
    }))
  }

  /** Probe public endpoint metadata only when the user explicitly requests it. */
  async probeGateways(): Promise<AiCloudGatewayProbe[]> {
    const gateways = await this.gateways()
    const probe = async (gateway: AiCloudGateway): Promise<AiCloudGatewayProbe> => {
      const samples: number[] = []
      let failure: AiCloudGatewayProbe['failure']
      for (let index = 0; index < 3; index++) {
        const started = performance.now()
        try {
          const response = await this.fetcher(gateway.baseUrl + '/api/v1/settings/public', {
            method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3_000),
          })
          await response.arrayBuffer()
          if (response.ok) samples.push(Math.max(0, Math.round(performance.now() - started)))
          else failure = 'http'
        } catch (error) {
          failure = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network'
        }
      }
      const sorted = [...samples].sort((a, b) => a - b)
      const medianMs = sorted.length === 0 ? undefined : (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2
      return {
        ...gateway,
        successes: samples.length, ...(failure ? { failure } : {}),
        status: samples.length >= 2 ? 'ready' : samples.length > 0 ? 'partial' : 'failed',
        ...(medianMs === undefined ? {} : { medianMs }),
      }
    }
    return Promise.all(gateways.map(probe))
  }

  /** Persist a selected supported endpoint without exposing account credentials. */
  async selectGateway(baseUrl: string, model?: string, provider?: string): Promise<AiCloudAccountSnapshot> {
    const revision = this.beginIdentityChange()
    return this.trackIdentityAction(revision, this.selectGatewayAtRevision(baseUrl, revision, model, provider))
  }

  private async selectGatewayAtRevision(baseUrl: string, revision: number, model?: string, provider?: string): Promise<AiCloudAccountSnapshot> {
    const selected = this.requireBase(baseUrl)
    const savedRevision = this.savedLoginRevision
    const login = await this.loadLogin(revision)
    const disabled = await this.automaticLoginDisabled()
    if (revision !== this.identityRevision || savedRevision !== this.savedLoginRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (login === undefined || disabled) {
      if (await this.loadSession()) throw new Error('GATEWAY_LOGIN_REQUIRED')
      await this.mutateSecrets(revision, () => this.secrets.set(PREFERRED_BASE_KEY, selected))
      return signedOut(selected)
    }
    const staged = new Map<string, string | undefined>()
    const candidate = new AiCloudClient({ fetch: this.fetcher, bases: [selected], metadata: this.metadata,
      secrets: {
        get: async key => staged.has(key) ? staged.get(key) : undefined,
        set: async (key, value) => { staged.set(key, value) },
        delete: async key => { staged.set(key, undefined) },
      },
    })
    const next = await candidate.login({ email: login.email, password: login.password, rememberPassword: true })
    if (next.status !== 'signedIn' || !next.models.some(row => !row.stale && row.capability !== 'image-generation' && row.capability !== 'media')
      || next.modelSync?.status === 'failed'
      || (model && !next.models.some(row => !row.stale && row.modelId === model && (!provider || row.providerId === provider)))) {
      throw new Error('GATEWAY_MODEL_UNAVAILABLE')
    }
    staged.set(PREFERRED_BASE_KEY, selected)
    await this.mutateSecrets(revision, async () => {
      if (savedRevision !== this.savedLoginRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const active = await this.loadSession()
      for (const id of active?.groupIds ?? []) {
        const key = KEY_PREFIX + id
        if (!staged.has(key)) staged.set(key, undefined)
      }
      const previous = new Map<string, string | undefined>()
      const put = (key: string, value: string | undefined) => value === undefined ? this.secrets.delete(key) : this.secrets.set(key, value)
      try {
        for (const [key, value] of staged) {
          previous.set(key, await this.secrets.get(key))
          await put(key, value)
        }
        if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      } catch (error) {
        for (const [key, value] of [...previous].reverse()) await put(key, value)
        throw error
      }
    })
    for (const id of candidate.discoveredGroups) this.discoveredGroups.add(id)
    return next
  }

  async publicConfig(gatewayBaseUrl?: string): Promise<AiCloudPublicConfig> {
    const base = gatewayBaseUrl === undefined ? await this.preferredBase() : this.requireBase(gatewayBaseUrl)
    const { body } = await this.request(base, '/settings/public')
    return parsePublicConfig(body)
  }

  async sendCode(input: AiCloudSendCodeRequest): Promise<AiCloudSendCodeResult> {
    const email = normalizedEmail(input.email)
    const base = input.gatewayBaseUrl === undefined ? await this.preferredBase() : this.requireBase(input.gatewayBaseUrl)
    const sent = await this.request(base, '/auth/send-verify-code', {
      method: 'POST', body: { email },
    })
    return { countdown: parseSendCodeResult(sent.body), gatewayBaseUrl: base }
  }

  async forgotPassword(input: AiCloudForgotPasswordRequest): Promise<void> {
    const email = normalizedEmail(input.email)
    const base = input.gatewayBaseUrl === undefined ? await this.preferredBase() : this.requireBase(input.gatewayBaseUrl)
    await this.request(base, '/auth/forgot-password', {
      method: 'POST', body: { email },
    })
  }

  async login(input: AiCloudLoginRequest): Promise<AiCloudAccountSnapshot> {
    const revision = this.beginIdentityChange()
    return this.trackIdentityAction(revision, this.loginAtRevision(input, revision))
  }

  private async loginAtRevision(input: AiCloudLoginRequest, revision: number): Promise<AiCloudAccountSnapshot> {
    const savedRevision = this.savedLoginRevision
    const email = normalizedEmail(input.email)
    const password = requiredPassword(input.password)
    const authenticated = await this.authenticate(email, password, revision)
    const account = await this.finishAuthentication(authenticated.baseUrl, email, password, authenticated.accessToken, undefined, input.rememberPassword !== false, revision, authenticated.userId, authenticated.lifetime, savedRevision)
    if (this.deferSync) return account
    try {
      return { ...await this.startDiscovery(revision, 'sync', true), balanceFreshness: account.balanceFreshness }
    } catch {
      return this.catalogFailure(account, revision)
    }
  }

  async register(input: AiCloudRegisterRequest): Promise<AiCloudAccountSnapshot> {
    const revision = this.beginIdentityChange()
    return this.trackIdentityAction(revision, this.registerAtRevision(input, revision))
  }

  private async registerAtRevision(input: AiCloudRegisterRequest, revision: number): Promise<AiCloudAccountSnapshot> {
    const base = input.gatewayBaseUrl === undefined ? await this.preferredBase() : this.requireBase(input.gatewayBaseUrl)
    const savedRevision = this.savedLoginRevision
    const config = await this.publicConfig(base)
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (!config.registrationEnabled || !config.emailVerifyEnabled || config.captchaEnabled || config.invitationCodeEnabled) {
      throw new Error('AI Cloud native registration is not available with the current server policy.')
    }
    const email = normalizedEmail(input.email)
    const password = requiredPassword(input.password)
    const verificationCode = required(input.verificationCode, 'Verification code')
    // Verification codes belong to one gateway. Never replay a one-time
    // registration on a backup after a timeout or validation failure.
    const registered = { ...await this.request(base, '/auth/register', {
      method: 'POST', body: { email, password, verify_code: verificationCode, project_code: 'zerowallscience' },
    }), base }
    let loginBody = registered.body
    let token = optionalAccessToken(registered.body)
    if (token === undefined) {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const login = await this.request(registered.base, '/auth/login', { method: 'POST', body: { email, password } })
      loginBody = login.body
      token = accessToken(login.body)
    }
    const account = await this.finishAuthentication(registered.base, email, password, token, config, input.rememberPassword !== false, revision, platformUserId(loginBody), lifetimeOf(loginBody), savedRevision)
    if (this.deferSync) return account
    try {
      return { ...await this.startDiscovery(revision, 'sync', true), balanceFreshness: account.balanceFreshness }
    } catch {
      return this.catalogFailure(account, revision)
    }
  }

  async current(): Promise<AiCloudAccountSnapshot> {
    const revision = this.identityRevision
    if (this.currentOperation?.revision === revision) return this.currentOperation.operation
    const operation = this.readCurrent(revision)
    this.currentOperation = { revision, operation }
    try { return await operation }
    finally { if (this.currentOperation?.operation === operation) this.currentOperation = undefined }
  }

  private async readCurrent(revision: number, renewed = false): Promise<AiCloudAccountSnapshot> {
    const action = this.identityAction
    if (action?.revision === revision) await action.settled
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const disabled = await this.secrets.get(MANUAL_SIGNOUT_KEY)
    if (disabled === '1' || disabled === 'authExpired') {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      return disabled === '1' ? signedOut() : { ...signedOut(), status: 'authExpired' }
    }
    const session = await this.loadSession()
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (session === undefined) return await this.restoreSavedLogin('signedOut', revision)
    try {
      const { body } = await this.request(session.baseUrl, '/auth/me', { token: session.accessToken })
      const userId = platformUserId(body)
      if (session.userId && userId && session.userId !== userId) {
        const next = this.beginIdentityChange()
        await this.trackIdentityAction(next, this.mutateSecrets(next, () => this.clearSession(session, true)))
        return signedOut()
      }
      const funds = { ...accountFunds(body), balanceUpdatedAt: new Date().toISOString(), ...(userId ? { userId } : {}) }
      const refreshed = await this.mergeSession(session, revision, funds)
      return snapshot(refreshed, 'current')
    } catch (error) {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      if (error instanceof GatewayHttpError && (error.status === 401 || error.status === 403)) {
        let canRetry = false
        if (!renewed) {
          try {
            const next = await this.renewSession(session, revision)
            if (next.accessToken !== session.accessToken) return this.readCurrent(revision, true)
          } catch (failure) {
            if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
            if (retryableLoginFailure(failure)) {
              const login = await this.loadLogin(revision)
              canRetry = login?.email === session.email && login.baseUrl === session.baseUrl
            }
          }
        }
        if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
        // Once the gateway rejects the session, stop in-flight operations before removing its grants.
        const next = this.beginIdentityChange()
        await this.trackIdentityAction(next, this.mutateSecrets(next, async () => {
          if (!canRetry) await this.secrets.set(MANUAL_SIGNOUT_KEY, 'authExpired')
          await this.clearSession(session, false)
        }))
        return { ...signedOut(), status: 'authExpired', ...(canRetry ? { autoLoginRetryable: true } : {}) }
      }
      const latest = await this.loadSession()
      if (revision !== this.identityRevision || !latest || latest.email !== session.email || latest.baseUrl !== session.baseUrl) throw new Error('ACCOUNT_STATE_CHANGED')
      return snapshot(latest, 'stale')
    }
  }

  async logout(): Promise<void> {
    const revision = this.beginIdentityChange()
    return this.trackIdentityAction(revision, this.finishLogout(revision))
  }

  private async finishLogout(revision: number): Promise<void> {
    await this.secretWrites.catch(() => {})
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const session = await this.loadSession()
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    // Signing out ends the active token session but intentionally keeps the
    // encrypted login record so the next sign-in can reuse it. A user can
    // remove the saved password by unchecking "remember password" at login.
    await this.mutateSecrets(revision, async () => {
      for (const groupId of this.discoveredGroups) await this.secrets.delete(`${KEY_PREFIX}${groupId}`)
      if (session !== undefined) await this.clearSession(session, false)
      else await this.secrets.delete(SESSION_KEY)
      await this.secrets.set(MANUAL_SIGNOUT_KEY, '1')
    })
    this.discoveredGroups.clear()
  }

  private async trackIdentityAction<T>(revision: number, operation: Promise<T>): Promise<T> {
    const action = { revision, settled: operation.then(() => undefined, () => undefined) }
    this.identityAction = action
    try { return await operation }
    finally { if (this.identityAction === action) this.identityAction = undefined }
  }

  async forgetLogin(): Promise<void> {
    ++this.savedLoginRevision
    await this.mutateSecrets(this.identityRevision, () => this.secrets.delete(LOGIN_KEY))
  }

  async savedLogin(): Promise<AiCloudSavedLogin | undefined> {
    const revision = this.identityRevision
    const savedRevision = this.savedLoginRevision
    const login = await this.loadLogin(revision)
    return !login || revision !== this.identityRevision || savedRevision !== this.savedLoginRevision ? undefined : { email: login.email, baseUrl: login.baseUrl, rememberPassword: true }
  }

  /** Re-authenticate with the encrypted login record without asking for input again. */
  async relogin(): Promise<AiCloudAccountSnapshot> {
    const revision = this.beginIdentityChange()
    return this.trackIdentityAction(revision, (async () => {
      const state = await this.restoreSavedLogin('authExpired', revision, true)
      if (state.status !== 'signedIn') throw new Error('Saved AI Cloud login is unavailable or expired.')
      return state
    })())
  }

  /** Read synchronized metadata without network requests, login restoration, or secret writes. */
  async groupCatalog(): Promise<AiCloudGroupCatalog> {
    return accountGroupCatalog(await this.cached())
  }

  /** Return the last verified account projection without authentication or network I/O. */
  async cached(): Promise<AiCloudAccountSnapshot> {
    const state = await this.metadataSnapshot()
    return state ?? signedOut()
  }

  /** Reconcile group catalogs. Only a full sync may provision missing keys. */
  async discoverModels(failedOnly = false, existingOnly = false): Promise<AiCloudAccountSnapshot> {
    return this.startDiscovery(this.identityRevision, failedOnly ? 'retry' : existingOnly ? 'check' : 'sync', false)
  }

  private async startDiscovery(revision: number, mode: DiscoveryMode, duringSignIn: boolean): Promise<AiCloudAccountSnapshot> {
    const session = await this.requireSession(duringSignIn)
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const key = `${revision}:${session.baseUrl}:${session.email}`
    if (this.modelDiscovery?.key === key) {
      const pending = this.modelDiscovery
      if (mode !== 'sync' || pending.mode === 'sync') return pending.operation
      await pending.operation
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      return this.startDiscovery(revision, mode, duringSignIn)
    }
    const operation = this.discoverSessionModels(session, revision, mode)
    this.modelDiscovery = { key, mode, operation }
    try { return await operation }
    finally { if (this.modelDiscovery?.operation === operation) this.modelDiscovery = undefined }
  }

  private async discoverSessionModels(session: StoredSession, revision: number, mode: DiscoveryMode): Promise<AiCloudAccountSnapshot> {
    const failedOnly = mode === 'retry'
    const assertCurrent = () => { if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED') }
    assertCurrent()
    const previous = [...(session.modelSync?.groups ?? []), ...(session.mediaSync?.groups ?? [])]
    if (failedOnly && !previous.some(group => group.status === 'failed')) return snapshot(session, 'stale')
    let groups: AvailableGroup[]
    let keys: ExistingKey[]
    try {
      groups = availableGroups((await this.request(session.baseUrl, '/groups/available', { token: session.accessToken })).body)
      assertCurrent()
      keys = existingKeys((await this.request(session.baseUrl, KEYS_PATH, { token: session.accessToken })).body)
    } catch (error) {
      assertCurrent()
      if (failedOnly) throw error
      return this.catalogFailure(snapshot(session, 'stale'), revision)
    }
    if (failedOnly) {
      // Do not provision newly added groups or transfer successful entries to a different protocol.
      groups = groups.filter(group => previous.some(row => row.groupId === String(group.id)))
      if (groups.some(group => (group.platform === 'imagevideo') !== !!session.mediaSync?.groups.some(row => row.groupId === String(group.id)))) {
        throw new Error('GROUP_CATALOG_CHANGED')
      }
    }
    const models: AiCloudManagedModel[] = []
    const mediaModels: AiCloudMediaModel[] = []
    const mediaResults: NonNullable<AiCloudAccountSnapshot['mediaSync']>['groups'] = []
    const checkedAt = new Date().toISOString()
    const results: NonNullable<AiCloudAccountSnapshot['modelSync']>['groups'] = []
    const groupIds: string[] = []
    const previousModels = new Map<string, AiCloudManagedModel[]>()
    for (const model of session.models) {
      const entries = previousModels.get(model.groupId) ?? []
      entries.push(model)
      previousModels.set(model.groupId, entries)
    }
    for (const group of groups) {
      assertCurrent()
      const groupId = String(group.id)
      const prior = previous.find(row => row.groupId === groupId)
      const bindings = keys.filter(candidate => candidate.groupId === group.id)
      const revoked = bindings.length > 0 && bindings.every(candidate => candidate.disabled)
      if (!revoked && failedOnly && prior?.status === 'succeeded') {
        groupIds.push(groupId)
        if (group.platform === 'imagevideo') {
          mediaModels.push(...(session.mediaModels ?? []).filter(row => row.groupId === groupId))
          mediaResults.push(prior)
        } else {
          models.push(...(previousModels.get(groupId) ?? []))
          results.push(prior)
        }
        continue
      }
      try {
        // Prefer the server's explicit group binding. A local key is only a
        // fallback for a group already recorded in this account's session. This
        // prevents stale credentials from being reused after an account switch.
        if (revoked) throw new Error('GROUP_KEY_REQUIRED')
        const localKey = session.groupIds.includes(groupId) ? await this.secrets.get(KEY_PREFIX + groupId) : undefined
        assertCurrent()
        let apiKey = bindings.find(candidate => !candidate.disabled && candidate.key)?.key ?? localKey
        if (apiKey === undefined) {
          if (mode !== 'sync' || bindings.length) throw new Error('GROUP_KEY_REQUIRED')
          assertCurrent()
          const created = await this.request(session.baseUrl, '/keys', {
            method: 'POST', token: session.accessToken, body: { name: 'ZeroWall Science', group_id: group.id },
          })
          apiKey = createdKey(created.body)
        }
        // Save a newly-created key before catalog I/O. A transient catalog
        // timeout must not make the next sync create another key for the same group.
        assertCurrent()
        this.discoveredGroups.add(groupId)
        if (localKey !== apiKey) await this.mutateSecrets(revision, () => this.secrets.set(KEY_PREFIX + groupId, apiKey!))
        groupIds.push(groupId)
        if (group.platform === 'imagevideo') {
          const reply = await this.request(session.baseUrl, `/media/capabilities?group_id=${groupId}`, { token: session.accessToken })
          assertCurrent()
          const entries = parseMediaCapabilities(reply.body, group, session.baseUrl)
          mediaModels.push(...entries)
          mediaResults.push({ groupId, groupName: group.name, status: 'succeeded', count: entries.length, checkedAt })
          continue
        }
        const modelReply = await this.rawRequest(`${session.baseUrl}/v1/models`, { token: apiKey })
        assertCurrent()
        for (const modelId of modelIds(modelReply, group.id)) {
          const image = modelImageCapability(modelReply, modelId, group.imageCapability === true)
          models.push({
            // pi-ai owns one streaming implementation per provider route. A
            // managed group can expose OpenAI, Anthropic, and compatibility
            // models together, so make the route protocol-homogeneous instead
            // of letting its first model decide every request's wire format.
            providerId: managedProviderId(groupId, modelId, !image && geminiChatGroup(group) ? 'gemini' : undefined),
            groupId,
            groupName: group.name,
            modelId,
            ...(image ? {
              capability: 'image-generation' as const,
              imageProtocol: group.protocol,
              imageProtocolSource: group.protocolSource,
              qualities: modelQualities(modelReply, modelId),
              resolutions: image.resolutions,
              aspectRatios: image.aspectRatios,
              imageSizes: image.imageSizes,
              supportsImageEdit: image.supportsImageEdit,
              supportsImageReferences: image.supportsImageReferences,
              supportsImageMask: image.supportsImageMask,
              ...(image.responseFormats?.length ? { imageResponseFormats: image.responseFormats } : {}),
            } : {}),
            ...modelCapacity(modelReply, modelId, this.metadata),
            ...modelReasoning(modelReply, modelId),
            // OpenAI-compatible transports append their resource path to a
            // `/v1` base URL, while the Anthropic SDK appends `/v1/messages`
            // itself. Keeping the protocol-specific base here avoids the
            // erroneous `/v1/v1/messages` URL for Claude routes.
            baseUrl: modelBaseUrl(session.baseUrl, modelId),
          })
        }
        results.push({ groupId, groupName: group.name, status: 'succeeded', count: models.filter(model => model.groupId === groupId).length, checkedAt })
      } catch (error) {
        assertCurrent()
        const lastSuccessAt = prior?.status === 'succeeded' ? prior.checkedAt : prior?.lastSuccessAt
        const failure = {
          groupId, groupName: group.name, status: 'failed' as const, checkedAt,
          ...(lastSuccessAt ? { lastSuccessAt } : {}),
          error: error instanceof GatewayHttpError ? `HTTP ${error.status}`
            : error instanceof Error && error.message === 'GROUP_KEY_REQUIRED' ? 'GROUP_KEY_REQUIRED'
              : error instanceof Error && error.name === 'TimeoutError' ? 'GROUP_TIMEOUT' : 'MODEL_SYNC_FAILED',
        }
        if (group.platform === 'imagevideo') {
          const old = (session.mediaModels ?? []).filter(model => model.groupId === groupId).map(model => ({ ...model, stale: true }))
          mediaModels.push(...old)
          mediaResults.push({ ...failure, count: old.length })
        } else {
          const old = (previousModels.get(groupId) ?? []).map(model => ({ ...model, stale: true }))
          models.push(...old)
          results.push({ ...failure, count: old.length })
        }
      }
    }
    assertCurrent()
    const live = await this.loadSession()
    if (live?.accessToken !== session.accessToken || live?.baseUrl !== session.baseUrl) throw new Error('ACCOUNT_STATE_CHANGED')
    const failures = results.filter(group => group.status === 'failed').length
    const modelSync: NonNullable<AiCloudAccountSnapshot['modelSync']> = { checkedAt, status: failures === 0 ? 'succeeded' : failures === results.length ? 'failed' : 'partial', groups: results }
    const mediaFailures = mediaResults.filter(group => group.status === 'failed').length
    const mediaSync: NonNullable<AiCloudAccountSnapshot['mediaSync']> = { checkedAt, status: mediaFailures === 0 ? 'succeeded' : mediaFailures === mediaResults.length ? 'failed' : 'partial', groups: mediaResults }
    const groupMetadata: AiCloudGroup[] = groups.map(({ id, name, ...metadata }) => ({ groupId: String(id), groupName: name, ...metadata }))
    const updated = await this.mergeSession(session, revision, {
      models, groupIds, groups: groupMetadata, modelSync, mediaModels: uniqueMediaModels(mediaModels), mediaSync,
      catalogSource: 'remote', credentialState: 'cached', lastCatalogSyncAt: checkedAt, syncErrorCode: undefined,
    })
    return snapshot(updated, 'stale')
  }

  /** Returns only user-facing authorization settings and debt. */
  async computeSettings(input?: ComputePreferences): Promise<ComputePreferences> {
    const revision = this.identityRevision
    const session = await this.requireSession()
    const options: RequestOptions = { token: session.accessToken }
    if (input) {
      if (![input.order_alert, input.daily_alert].every(v => Number.isFinite(v) && v >= 0)) throw new Error('INVALID_ALERT')
      options.method = 'PUT'
      options.body = { ...input, order_alert: String(input.order_alert), daily_alert: String(input.daily_alert) }
    }
    const { body } = await this.request(session.baseUrl, '/service-billing/' + (input ? 'authorizations/cellgemma' : 'account'), options)
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_CHANGED')
    const data = envelope(body)
    const p = Array.isArray(data.authorizations) ? data.authorizations.find(x => x.product === 'cellgemma') : undefined
    return { enabled: p?.enabled === true, order_alert: Number(p?.order_alert ?? 50), daily_alert: Number(p?.daily_alert ?? 200), warn_low: p?.warn_low !== false, warn_limit: p?.warn_limit !== false, show_summary: p?.show_summary !== false, outstanding: Number(data.outstanding ?? 0) }
  }

  /** A short grant for a single binding. Never expose this as a Remote method. */
  async computeGrant(scope: string, binding: string): Promise<string> {
    const revision = this.identityRevision
    let refreshed = false
    while (true) {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const session = await this.requireSession()
      try {
        const { body } = await this.request(session.baseUrl, '/service-billing/grants', {
          method: 'POST', token: session.accessToken, body: { product: 'cellgemma', scope, binding },
        })
        const data = envelope(body)
        const grant = stringField(data, ['grant', 'service_grant', 'serviceGrant'])
        if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
        if (!grant || !/^[a-f0-9]{64}$/u.test(grant)) throw new Error('BILLING_GRANT_INVALID')
        return grant
      } catch (error) {
        if (!refreshed && error instanceof GatewayHttpError && [401, 403].includes(error.status) && revision === this.identityRevision) {
          const renewed = await this.renewSession(session, revision).catch(() => undefined)
          if (renewed && renewed.accessToken !== session.accessToken) {
            refreshed = true
            continue
          }
        }
        throw error
      }
    }
  }

  // Payment replies must stay with the initiating account, including a late order verification.
  private async paymentRequest(path: string, payload?: Record<string, unknown>): Promise<{ session: StoredSession; body: string }> {
    const revision = this.identityRevision
    const session = await this.requireSession()
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const { body } = await this.request(session.baseUrl, '/payment/' + path, {
      token: session.accessToken, ...(payload ? { method: 'POST', body: payload } : {}),
    })
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    return { session, body }
  }

  async listOrders(): Promise<AiCloudPaymentOrder[]> {
    const { body } = await this.paymentRequest('orders/my?page=1&page_size=10')
    return paymentOrders(body)
  }

  private async renewSession(session: StoredSession, revision: number): Promise<StoredSession> {
    if (this.renewal?.revision === revision) return this.renewal.operation
    const operation = this.refreshToken(session, revision)
    this.renewal = { revision, operation }
    try { return await operation }
    finally { if (this.renewal?.operation === operation) this.renewal = undefined }
  }

  private async refreshToken(session: StoredSession, revision: number): Promise<StoredSession> {
    const current = await this.requireSession()
    if (revision !== this.identityRevision || current.email !== session.email || current.baseUrl !== session.baseUrl ||
        (session.userId !== undefined && current.userId !== session.userId)) throw new Error('ACCOUNT_STATE_CHANGED')
    if (current.accessToken !== session.accessToken) return current
    if (session.refreshToken) {
      try {
        const { body } = await this.request(session.baseUrl, '/auth/refresh', {
          method: 'POST', body: { refresh_token: session.refreshToken },
        })
        const id = platformUserId(body)
        if (session.userId && id && id !== session.userId) throw new Error('ACCOUNT_STATE_CHANGED')
        return await this.mergeSession(session, revision, { accessToken: accessToken(body), ...lifetimeOf(body) })
      } catch (error) {
        if (!(error instanceof GatewayHttpError) || ![400, 401, 403].includes(error.status)) throw error
      }
    }
    const savedRevision = this.savedLoginRevision
    const login = await this.loadLogin(revision)
    if (!login || login.email !== session.email || login.baseUrl !== session.baseUrl || savedRevision !== this.savedLoginRevision) return session
    const next = await this.authenticate(login.email, login.password, revision, [session.baseUrl])
    if (savedRevision !== this.savedLoginRevision || (session.userId !== undefined && next.userId !== session.userId)) throw new Error('ACCOUNT_STATE_CHANGED')
    return this.mergeSession(session, revision, { accessToken: next.accessToken, ...next.lifetime })
  }

  async projectLogin(application: string): Promise<{ url: string; proof: string; expiresAt?: number }> {
    if (application === 'usage' || application === 'pricing') return this.accountPage(application)
    const callback = PROJECT_CALLBACKS.get(application)
    if (!callback) throw new Error('Unknown application')
    const { origin, pathname } = new URL(callback)
    const revision = this.identityRevision
    if (this.identityAction?.revision === revision) await this.identityAction.settled
    const session = await this.requireSession()
    if (revision !== this.identityRevision || await this.automaticLoginDisabled()) throw new Error('ACCOUNT_STATE_CHANGED')
    const issue = async (account: StoredSession) => {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const state = randomBytes(32).toString('base64url')
      const response = await this.request(account.baseUrl, '/creative-studio/handoff', {
        method: 'POST', token: account.accessToken,
        body: { application, state, target_origin: origin, callback_path: pathname },
      })
      const data = envelope(response.body)
      if (data.callback_url !== callback || typeof data.code !== 'string' || !/^[\w-]{43}$/u.test(data.code) ||
          revision !== this.identityRevision) throw new Error('Invalid project launch')
      const expiresAt = projectExpiry(account)
      return { url: callback, proof: data.code + '.' + state, ...(expiresAt ? { expiresAt } : {}) }
    }
    const deadline = projectExpiry(session)
    const account = deadline !== undefined && deadline - Date.now() <= 120_000
      ? await this.renewSession(session, revision) : session
    try { return await issue(account) }
    catch (error) {
      if (!(error instanceof GatewayHttpError) || error.status !== 401 || revision !== this.identityRevision) throw error
      if (account === session) {
        const renewed = await this.renewSession(account, revision)
        if (renewed.accessToken !== account.accessToken) return issue(renewed)
      }
      throw error
    }
  }

  /** Only the local guest reservation id crosses the renderer RPC. */
  private async accountPage(page: 'usage' | 'pricing'): Promise<{ url: string; proof: string }> {
    const sink = this.desktopPages
    if (!sink) throw new Error('DESKTOP_BROWSER_REQUIRED')
    const revision = this.identityRevision
    let account = await this.requireSession()
    const expiry = projectExpiry(account)
    if (expiry !== undefined && expiry - Date.now() <= 120_000) account = await this.renewSession(account, revision)
    if (!account.userId) {
      const { body } = await this.request(account.baseUrl, '/auth/me', { token: account.accessToken })
      const userId = platformUserId(body)
      if (!userId) throw new Error('ACCOUNT_STATE_CHANGED')
      account = await this.mergeSession(account, revision, { userId })
    }
    const url = account.baseUrl + (page === 'usage' ? '/usage' : '/model-plaza?embedded=1')
    const id = randomBytes(32).toString('base64url')
    if (!account.userId || revision !== this.identityRevision || sink !== this.desktopPages) throw new Error('ACCOUNT_STATE_CHANGED')
    await sink.issue({ id, url, token: account.accessToken, userId: account.userId })
    if (revision !== this.identityRevision || sink !== this.desktopPages) throw new Error('ACCOUNT_STATE_CHANGED')
    return { url, proof: id }
  }

  async checkoutInfo(): Promise<AiCloudCheckoutInfo> {
    const { session, body } = await this.paymentRequest('checkout-info')
    return checkoutInfo(body, session.rechargeUrl)
  }

  async createOrder(input: AiCloudCreateOrderRequest): Promise<AiCloudPaymentOrder> {
    if (!Number.isFinite(input.amount) || input.amount < 10) throw new Error('Recharge amount must be at least 10.')
    const paymentType = supportedPaymentType(input.paymentType)
    if (!paymentType) throw new Error('Unsupported payment type.')
    const { body } = await this.paymentRequest('orders', {
      amount: input.amount, payment_type: paymentType, order_type: 'balance', payment_source: 'zerowallscience-desktop', is_mobile: false,
    })
    return paymentOrder(paymentOrderPayload(JSON.parse(body) as unknown))
  }

  async getOrder(input: AiCloudGetOrderRequest): Promise<AiCloudPaymentOrder> {
    if (!Number.isSafeInteger(input.orderId) || input.orderId <= 0) throw new Error('Invalid payment order id.')
    const { body } = await this.paymentRequest(`orders/${input.orderId}`)
    return paymentOrder(paymentOrderPayload(JSON.parse(body) as unknown))
  }

  async verifyOrder(input: AiCloudVerifyOrderRequest): Promise<AiCloudPaymentOrder> {
    const outTradeNo = required(input.outTradeNo, 'Payment order number')
    if (outTradeNo.length > 160) throw new Error('Invalid payment order number.')
    const revision = this.identityRevision
    const { body } = await this.paymentRequest('orders/verify', { out_trade_no: outTradeNo })
    const payload = paymentOrderPayload(JSON.parse(body) as unknown)
    try {
      return paymentOrder(payload)
    } catch {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const existing = (await this.listOrders()).find(order => order.outTradeNo === outTradeNo)
      if (existing === undefined) throw new Error('AI Cloud returned an invalid payment order.')
      return paymentOrder({
        id: existing.id,
        out_trade_no: existing.outTradeNo,
        amount: existing.amount,
        payment_type: existing.paymentType,
        ...(existing.paymentUrl === undefined ? {} : { payment_url: existing.paymentUrl }),
        ...(existing.qrCode === undefined ? {} : { qr_code: existing.qrCode }),
        ...(existing.createdAt === undefined ? {} : { created_at: existing.createdAt }),
        ...payload,
      })
    }
  }

  private async finishAuthentication(baseUrl: string, email: string, password: string, accessToken: string, config?: AiCloudPublicConfig, rememberPassword = true, revision = this.identityRevision, userId?: number, lifetime: SessionLifetime = {}, savedRevision = this.savedLoginRevision): Promise<AiCloudAccountSnapshot> {
    const prior = await this.loadSession()
    // A refreshed token must not erase a working catalog before discovery has
    // succeeded. Never carry routes across accounts or regional gateways.
    const sameIdentity = prior?.userId && userId ? prior.userId === userId : prior?.email.toLowerCase() === email.toLowerCase()
    const retained = sameIdentity && prior?.baseUrl === baseUrl ? prior : undefined
    let balance = retained?.balance ?? 0
    let currency = retained?.currency ?? 'CNY'
    let freshness: 'current' | 'stale' = 'stale'
    if (!this.deferSync) try {
      const me = await this.request(baseUrl, '/auth/me', { token: accessToken })
      userId ??= platformUserId(me.body)
      ;({ balance, currency } = accountFunds(me.body))
      freshness = 'current'
    } catch {
      // A billing outage must not discard a valid login.
    }
    const session: StoredSession = {
      ...retained,
      ...(userId ? { userId } : {}),
      baseUrl, email, accessToken, balance, currency, models: [], groupIds: [],
      ...(freshness === 'current' ? { balanceUpdatedAt: new Date().toISOString() } : {}),
      ...(retained === undefined ? {} : { models: retained.models, groupIds: retained.groupIds }),
      ...(config?.rechargeUrl === undefined ? {} : { rechargeUrl: config.rechargeUrl }),
      ...(config?.lowBalanceThreshold === undefined ? {} : { lowBalanceThreshold: config.lowBalanceThreshold }),
    }
    delete session.refreshToken
    delete session.expiresAt
    Object.assign(session, lifetime)
    if (retained === undefined && prior !== undefined) {
      // A new account must never inherit keys discovered for the previous
      // account. The session records the exact group IDs whose credentials
      // were created or reused, so cleanup remains scoped to known keys.
      await this.mutateSecrets(revision, async () => {
        for (const groupId of prior.groupIds) await this.secrets.delete(`${KEY_PREFIX}${groupId}`)
      })
    }
    await this.storeSession(session, revision)
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    await this.mutateSecrets(revision, async () => {
      await this.secrets.delete(MANUAL_SIGNOUT_KEY)
      if (rememberPassword && savedRevision === this.savedLoginRevision) await this.storeLogin({ baseUrl, email, password })
      else await this.secrets.delete(LOGIN_KEY)
    })
    return snapshot(session, freshness)
  }

  private async authenticate(email: string, password: string, revision: number, bases?: readonly string[]): Promise<{ baseUrl: string; accessToken: string; userId: number | undefined; lifetime: SessionLifetime }> {
    const authenticated = await this.withFailover(async (base) => {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      const { body } = await this.request(base, '/auth/login', { method: 'POST', body: { email, password } })
      return { body: accessToken(body), userId: platformUserId(body), lifetime: lifetimeOf(body) }
    }, bases)
    return { baseUrl: authenticated.base, accessToken: authenticated.body, userId: authenticated.userId, lifetime: authenticated.lifetime }
  }

  private async restoreSavedLogin(fallback: 'signedOut' | 'authExpired', revision = this.identityRevision, explicit = false): Promise<AiCloudAccountSnapshot> {
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const savedRevision = this.savedLoginRevision
    const manuallySignedOut = await this.automaticLoginDisabled()
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (manuallySignedOut && !explicit) return fallback === 'authExpired' ? { ...signedOut(), status: 'authExpired' } : signedOut()
    const login = await this.loadLogin(revision)
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (login === undefined) return fallback === 'authExpired' ? { ...signedOut(), status: 'authExpired' } : signedOut()
    if (savedRevision !== this.savedLoginRevision) return signedOut()
    try {
      // Existing installs retain their working gateway on startup. New logins
      // still default to the primary node through orderedBases().
      const authenticated = await this.authenticate(login.email, login.password, revision, [
        login.baseUrl,
        ...this.bases.filter((base) => base !== login.baseUrl),
      ])
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      if (savedRevision !== this.savedLoginRevision) return signedOut()
      const account = await this.finishAuthentication(
        authenticated.baseUrl, login.email, login.password, authenticated.accessToken,
        undefined, true, revision, authenticated.userId, authenticated.lifetime, savedRevision,
      )
      if (this.deferSync) return account
      try {
        return { ...await this.startDiscovery(revision, 'sync', true), balanceFreshness: account.balanceFreshness }
      } catch {
        if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
        return this.catalogFailure(account, revision)
      }
    } catch (error) {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      if (!retryableLoginFailure(error)) {
        if (!explicit) await this.mutateSecrets(revision, () => this.secrets.set(MANUAL_SIGNOUT_KEY, 'authExpired'))
        return { ...signedOut(), status: 'authExpired' }
      }
      return { ...signedOut(), status: fallback, autoLoginRetryable: true }
    }
  }

  private async catalogFailure(account: AiCloudAccountSnapshot, revision: number): Promise<AiCloudAccountSnapshot> {
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    const session = await this.loadSession()
    if (session === undefined) return account
    const checkedAt = new Date().toISOString()
    const failed = (models: AiCloudManagedModel[], previous: StoredSession['modelSync']): NonNullable<StoredSession['modelSync']> => ({
      checkedAt, status: 'failed', groups: [...new Map([...(previous?.groups ?? []), ...models].map(row => [row.groupId, row])).values()].map(row => {
        const prior = previous?.groups.find(group => group.groupId === row.groupId)
        const lastSuccessAt = prior?.status === 'succeeded' ? prior.checkedAt : prior?.lastSuccessAt
        return { groupId: row.groupId, groupName: row.groupName, status: 'failed', count: models.filter(model => model.groupId === row.groupId).length,
          ...(lastSuccessAt ? { lastSuccessAt } : {}), checkedAt, error: 'MODEL_SYNC_FAILED' }
      }),
    })
    const retained = await this.mergeSession(session, revision, {
      models: session.models.map(model => ({ ...model, stale: true })), mediaModels: (session.mediaModels ?? []).map(model => ({ ...model, stale: true })),
      modelSync: failed(session.models, session.modelSync), mediaSync: failed(session.mediaModels ?? [], session.mediaSync),
      catalogSource: 'cache', syncErrorCode: 'MODEL_SYNC_FAILED',
    })
    return snapshot(retained, account.balanceFreshness)
  }

  private async loadSession(): Promise<StoredSession | undefined> {
    const raw = await this.secrets.get(SESSION_KEY)
    if (raw === undefined) return undefined
    const parsed = JSON.parse(raw) as StoredSession
    if (!this.bases.includes(parsed.baseUrl) || typeof parsed.accessToken !== 'string' || parsed.accessToken.length === 0) {
      throw new Error('Stored AI Cloud session is invalid.')
    }
    // Older sessions stored group names only on their model rows. Restore the
    // same groups for assistants and the DSH directory, without inventing rates.
    const boundGroups = new Set(parsed.groupIds)
    const savedGroups = parsed.groups?.length ? parsed.groups : accountGroupCatalog({
      status: 'signedIn', models: parsed.models.filter(model => boundGroups.has(model.groupId)),
    }).groups
    const groups = savedGroups.map(group => ({ ...group,
      protocol: normalizeImageProtocol(group.protocolSource === 'group-type' ? group.protocol : group.platform ?? group.protocol),
      protocolSource: group.protocolSource === 'group-type' || ['openai', 'gemini'].includes(group.platform ?? '') ? 'group-type' as const : 'openai-default' as const,
    }))
    const groupProtocols = new Map(groups.map(group => [group.groupId, group.protocol]))
    const groupsById = new Map(groups.map(group => [group.groupId, group]))
    return {
      ...parsed,
      groups,
      models: parsed.models.filter(model => model.capability !== 'media').map(model => ({
        ...model,
        ...(!boundGroups.has(model.groupId) ? { stale: true } : {}),
        ...(model.capacitySource !== 'models-dev' && (model.contextWindow !== undefined || model.maxOutputTokens !== undefined) ? {} : modelCapacity('{"data":[]}', model.modelId, this.metadata)),
        providerId: managedProviderId(model.groupId, model.modelId,
          model.capability !== 'image-generation' && geminiChatGroup({ ...groupsById.get(model.groupId), groupName: model.groupName }) ? 'gemini' : undefined),
        baseUrl: modelBaseUrl(parsed.baseUrl, model.modelId),
        ...(model.capability === 'image-generation' || groupsById.get(model.groupId)?.imageCapability === true
          || isImageGenerationGroup(model.groupName) || isImageGenerationGroup(groupsById.get(model.groupId)?.groupName ?? '')
          || (model.capability !== 'chat' && isKnownImageModel(model.modelId)) ? {
          capability: 'image-generation' as const,
          imageProtocol: groupProtocols.get(model.groupId) ?? model.imageProtocol ?? 'openai',
          imageProtocolSource: groups.find(group => group.groupId === model.groupId)?.protocolSource ?? model.imageProtocolSource ?? 'openai-default',
          qualities: imageQualityChoices(model.modelId, model.qualities ?? []),
        } : {}),
      })),
      mediaModels: (parsed.mediaModels ?? []).map(model => ({ ...model, imageProtocol: model.imageProtocol ?? groupProtocols.get(model.groupId) ?? 'openai', imageProtocolSource: model.imageProtocolSource ?? groups.find(group => group.groupId === model.groupId)?.protocolSource ?? 'openai-default' })),
    }
  }

  private async loadLogin(revision = this.identityRevision): Promise<StoredLogin | undefined> {
    const raw = await this.secrets.get(LOGIN_KEY)
    if (raw === undefined) return undefined
    const parsed = JSON.parse(raw) as Partial<StoredLogin>
    if (!this.bases.includes(parsed.baseUrl ?? '') || typeof parsed.email !== 'string' || !parsed.email.trim()
      || typeof parsed.password !== 'string' || parsed.password.length === 0) {
      await this.mutateSecrets(revision, () => this.secrets.delete(LOGIN_KEY))
      return undefined
    }
    return { baseUrl: parsed.baseUrl!, email: parsed.email.trim(), password: parsed.password }
  }

  private async requireSession(duringSignIn = false): Promise<StoredSession> {
    const revision = this.identityRevision
    if (!duringSignIn && this.identityAction?.revision === revision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (await this.automaticLoginDisabled()) throw new Error('Sign in to AI Cloud first.')
    const session = await this.loadSession()
    if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (session === undefined) throw new Error('Sign in to AI Cloud first.')
    return session
  }

  private async mutateSecrets(revision: number, action: () => Promise<void>): Promise<void> {
    const next = this.secretWrites.catch(() => {}).then(async () => {
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
      await action()
      if (revision !== this.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    })
    this.secretWrites = next
    await next
  }
  /** Merge independent billing and catalog writes inside the same serialized operation. */
  private async mergeSession(session: StoredSession, revision: number, patch: Partial<StoredSession>): Promise<StoredSession> {
    let updated = session
    await this.mutateSecrets(revision, async () => {
      const live = await this.loadSession()
      if (live?.accessToken !== session.accessToken || live.baseUrl !== session.baseUrl || live.email !== session.email) throw new Error('ACCOUNT_STATE_CHANGED')
      updated = { ...live, ...patch }
      if (patch.groupIds) {
        for (const id of live.groupIds) {
          if (!patch.groupIds.includes(id)) await this.secrets.delete(KEY_PREFIX + id)
        }
      }
      if (patch.accessToken && patch.accessToken !== live.accessToken) {
        if (!patch.expiresAt) delete updated.expiresAt
        if (!patch.refreshToken) delete updated.refreshToken
      }
      await this.secrets.set(SESSION_KEY, JSON.stringify(updated))
    })
    return updated
  }

  private storeSession(session: StoredSession, revision = this.identityRevision): Promise<void> {
    return this.mutateSecrets(revision, () => this.secrets.set(SESSION_KEY, JSON.stringify(session)))
  }

  private async storeLogin(login: StoredLogin): Promise<void> {
    await this.secrets.set(LOGIN_KEY, JSON.stringify(login))
  }

  private async automaticLoginDisabled(): Promise<boolean> {
    const state = await this.secrets.get(MANUAL_SIGNOUT_KEY)
    return state === '1' || state === 'authExpired'
  }

  private async clearSession(session: StoredSession, clearLogin: boolean): Promise<void> {
    await Promise.all([
      this.secrets.delete(SESSION_KEY),
      ...session.groupIds.map((id) => this.secrets.delete(`${KEY_PREFIX}${id}`)),
      ...(clearLogin ? [this.secrets.delete(LOGIN_KEY), this.secrets.delete(PREFERRED_BASE_KEY)] : []),
    ])
  }

  private async preferredBase(): Promise<string> {
    const stored = await this.secrets.get(PREFERRED_BASE_KEY)
    return stored === undefined ? this.bases[0]! : this.requireBase(stored)
  }

  private requireBase(value: string): string {
    const base = value.trim().replace(/\/$/, '')
    if (!this.bases.includes(base)) throw new Error('Unsupported AI Cloud gateway.')
    return base
  }

  private async orderedBases(): Promise<readonly string[]> {
    const preferred = await this.preferredBase()
    return [preferred, ...this.bases.filter((base) => base !== preferred)]
  }

  private async withFailover<T extends { body: string }>(operation: (base: string) => Promise<T>, bases?: readonly string[]): Promise<T & { base: string }> {
    let lastError: unknown
    for (const base of bases ?? await this.orderedBases()) {
      try { return { ...await operation(base), base } } catch (error) {
        if (error instanceof GatewayHttpError) throw error
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('AI Cloud is unreachable.')
  }

  private async request(base: string, path: string, options: RequestOptions = {}): Promise<{ body: string }> {
    return { body: await this.rawRequest(`${base}/api/v1${path}`, options) }
  }

  private async rawRequest(url: string, options: RequestOptions = {}): Promise<string> {
    const response = await this.fetcher(url, {
      method: options.method ?? 'GET',
      redirect: 'error',
      headers: {
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = await response.text()
    if (!response.ok) throw new GatewayHttpError(response.status, errorMessage(response.status, body))
    return body
  }
}

function parseMediaCapabilities(body: string, group: AvailableGroup, baseUrl: string): AiCloudMediaModel[] {
  const value = envelope(body)
  if (Number(value.group_id) !== group.id || value.platform !== 'imagevideo' || !Array.isArray(value.models)) throw new Error('INVALID_MEDIA_CATALOG')
  const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  return value.models.map((raw): AiCloudMediaModel => {
    if (!isRecord(raw) || typeof raw.model !== 'string' || !raw.model || typeof raw.profile_id !== 'string' || !['image', 'video', 'audio'].includes(String(raw.media_type))) throw new Error('INVALID_MEDIA_CAPABILITY')
    const duration = isRecord(raw.duration) ? raw.duration : {}
    const materials: AiCloudMediaModel['materials'] = {}
    if (isRecord(raw.materials)) for (const [key, v] of Object.entries(raw.materials)) if (isRecord(v)) materials[key] = {
      formats: strings(v.formats),
      ...(typeof v.reference_field === 'string' ? { reference_field: v.reference_field } : {}),
      ...(typeof v.max_count === 'number' ? { max_count: v.max_count } : {}),
      ...(typeof v.max_file_bytes === 'number' ? { max_file_bytes: v.max_file_bytes } : {}),
      ...(typeof v.max_duration_seconds === 'string' ? { max_duration_seconds: v.max_duration_seconds } : {}),
    }
    return {
      providerId: `zerowall-ai-cloud-${group.id}`, groupId: String(group.id), groupName: group.name,
      baseUrl: `${baseUrl}/v1`, modelId: raw.model, capability: 'media', imageProtocol: group.protocol, imageProtocolSource: group.protocolSource, profileId: raw.profile_id,
      version: typeof raw.version === 'string' ? raw.version : '', mediaType: raw.media_type as AiCloudMediaModel['mediaType'], operations: strings(raw.operations),
      ...(typeof raw.reference_field === 'string' ? { referenceField: raw.reference_field } : {}),
      ...(typeof raw.reference_shape === 'string' ? { referenceShape: raw.reference_shape } : {}),
      requestFormat: raw.request_format === undefined || raw.request_format === 'legacy' ? 'legacy' : raw.request_format === 'unified' || raw.request_format === 'yunfei_multimodal' || raw.request_format === 'v6k_url' ? raw.request_format : (() => { throw new Error('INVALID_MEDIA_REQUEST_FORMAT') })(),
      duration: { ...(typeof duration.mode === 'string' ? { mode: duration.mode } : {}), values: Array.isArray(duration.values) ? duration.values.filter((x): x is number => typeof x === 'number') : [],
        ...Object.fromEntries(['min', 'max', 'default', 'required'].filter(key => ['number', 'boolean'].includes(typeof duration[key])).map(key => [key, duration[key]])) },
      sizes: strings(raw.sizes), resolutions: strings(raw.resolutions), aspectRatios: strings(raw.aspect_ratios), qualities: strings(raw.qualities), formats: strings(raw.formats), materials,
      pollSeconds: typeof raw.poll_seconds === 'number' ? Math.max(1, raw.poll_seconds) : 5,
      ...(typeof raw.max_request_bytes === 'number' ? { maxRequestBytes: raw.max_request_bytes } : {}),
      ...(typeof raw.observation_seconds === 'number' ? { observationSeconds: raw.observation_seconds } : {}),
    }
  })
}

interface RequestOptions { method?: 'POST' | 'PUT'; body?: Record<string, unknown>; token?: string }
class GatewayHttpError extends Error { constructor(readonly status: number, message: string) { super(message) } }

function retryableLoginFailure(error: unknown): boolean {
  if (error instanceof GatewayHttpError) return error.status === 408 || error.status === 429 || error.status >= 500
  return !(error instanceof Error && error.message === 'ACCOUNT_STATE_CHANGED')
}

declare module '@deepseek-ai/cordis' {
  interface Context { zerowallAccount: ZeroWallAccountService }
  interface Events {
    'zerowall/account-updated'(snapshot: AiCloudAccountSnapshot, discovered?: boolean): void
  }
}

export class ZeroWallAccountService extends TypertRemoteService {
  static inject = ['credentials']
  private readonly client: AiCloudClient
  constructor(private readonly runtimeCtx: Context) {
    super(runtimeCtx, 'zerowallAccount')
    const metadata = new ModelMetadata()
    this.client = new AiCloudClient({ secrets: new DshSecretStore(runtimeCtx.credentials), metadata, deferSync: true })
    runtimeCtx.inject(['desktopAccountPages'], scope => {
      const sink = scope.get('desktopAccountPages') as DesktopPageAccess
      scope.effect(() => this.client.bindDesktopPages(sink), 'ai-cloud: private account pages')
    })
    runtimeCtx.effect(() => {
      const abort = new AbortController()
      const path = dshHomePath('cache', 'zerowall', 'models-dev.json')
      const operation = Promise.resolve().then(async () => {
        const metadataStarted = performance.now()
        await metadata.load(path, abort.signal)
        if (abort.signal.aborted) return
        runtimeCtx.logger.debug(`ai-cloud: model metadata cache load ${Math.round(performance.now() - metadataStarted)}ms`)
        const publish = async () => {
          const state = await this.client.metadataSnapshot()
          if (!abort.signal.aborted && state !== undefined) this.publish(state)
        }
        await publish()
        const refreshStarted = performance.now()
        await metadata.refresh(path, abort.signal)
        runtimeCtx.logger.debug(`ai-cloud: model metadata refresh ${Math.round(performance.now() - refreshStarted)}ms`)
        await publish()
      }).catch((_error: unknown) => {
        if (!abort.signal.aborted) runtimeCtx.logger.warn('Model metadata refresh failed; retained the cached or bundled catalog.')
      })
      return async () => { abort.abort(); await operation }
    }, 'ai-cloud: startup model metadata')
  }
  @Remote('publicConfig') publicConfig(gatewayBaseUrl?: string): Promise<AiCloudPublicConfig> { return this.client.publicConfig(gatewayBaseUrl) }
  @Remote('gateways') gateways(): Promise<AiCloudGateway[]> { return this.client.gateways() }
  @Remote('probeGateways') probeGateways(): Promise<AiCloudGatewayProbe[]> { return this.client.probeGateways() }
  @Remote('groupCatalog') groupCatalog(): Promise<AiCloudGroupCatalog> { return this.client.groupCatalog() }
  @Remote('selectGateway') async selectGateway(baseUrl: string, model?: string, provider?: string): Promise<AiCloudAccountSnapshot> {
    const selected = this.runtimeCtx.get('agentDefaultModel')?.currentSelection()
    const managed = selected?.provider.startsWith('zerowall-ai-cloud-') ? selected : undefined
    const snapshot = await this.client.selectGateway(baseUrl, model ?? managed?.model, provider ?? managed?.provider)
    await this.runtimeCtx.parallel('zerowall/account-updated', snapshot, true)
    return snapshot
  }
  @Remote('sendCode') sendCode(input: AiCloudSendCodeRequest): Promise<AiCloudSendCodeResult> { return this.client.sendCode(input) }
  @Remote('forgotPassword') forgotPassword(input: AiCloudForgotPasswordRequest): Promise<void> { return this.client.forgotPassword(input) }
  @Remote('login') async login(input: AiCloudLoginRequest): Promise<AiCloudAccountSnapshot> { return this.publish(await this.client.login(input)) }
  @Remote('register') async register(input: AiCloudRegisterRequest): Promise<AiCloudAccountSnapshot> { return this.publish(await this.client.register(input)) }
  @Remote('current') async current(): Promise<AiCloudAccountSnapshot> {
    return this.publish(await this.client.current())
  }
  /** Match the generation before and after awaiting credentials for an account-scoped action. */
  identityRevision(): number { return this.client.revision }

  @Remote('cached') cached(): Promise<AiCloudAccountSnapshot> { return this.client.cached() }

  @Remote('hasSavedDefault') hasSavedDefault(): boolean {
    return this.runtimeCtx.get('zerowallCloudDefaults')?.hasSavedDefault() ?? false
  }

  @Remote('setDefaultModel') async setDefaultModel(groupId: string, providerId: string, modelId: string): Promise<void> {
    const controller = this.runtimeCtx.get('zerowallCloudDefaults')
    if (!controller) throw new Error('CLOUD_MODEL_SERVICE_UNAVAILABLE')
    await controller.choose(await this.client.cached(), groupId, providerId, modelId)
  }

  @Remote('forgetLogin') forgetLogin(): Promise<void> { return this.client.forgetLogin() }
  @Remote('savedLogin') savedLogin(): Promise<AiCloudSavedLogin | undefined> { return this.client.savedLogin() }
  @Remote('relogin') async relogin(): Promise<AiCloudAccountSnapshot> { return this.publish(await this.client.relogin()) }
  @Remote('logout') async logout(): Promise<void> { await this.client.logout(); this.publish(signedOut()) }
  @Remote('discoverModels') async discoverModels(failedOnly?: boolean, existingOnly?: boolean): Promise<AiCloudAccountSnapshot> {
    const snapshot = await this.client.discoverModels(failedOnly, existingOnly)
    await this.runtimeCtx.parallel('zerowall/account-updated', snapshot, true)
    return snapshot
  }
  @Remote('listOrders') listOrders(): Promise<AiCloudPaymentOrder[]> { return this.client.listOrders() }
  /** Supplies a scoped grant only to the trusted Host transport. */
  computeGrant(scope: string, binding: string): Promise<string> { return this.client.computeGrant(scope, binding) }
  @Remote('computeSettings') computeSettings(input?: ComputePreferences): Promise<ComputePreferences> { return this.client.computeSettings(input) }
  @Remote('projectLogin') projectLogin(application: string): Promise<{ url: string; proof: string; expiresAt?: number }> { return this.client.projectLogin(application) }
  @Remote('checkoutInfo') checkoutInfo(): Promise<AiCloudCheckoutInfo> { return this.client.checkoutInfo() }
  @Remote('createOrder') createOrder(input: AiCloudCreateOrderRequest): Promise<AiCloudPaymentOrder> { return this.client.createOrder(input) }
  @Remote('getOrder') getOrder(input: AiCloudGetOrderRequest): Promise<AiCloudPaymentOrder> { return this.client.getOrder(input) }
  @Remote('verifyOrder') verifyOrder(input: AiCloudVerifyOrderRequest): Promise<AiCloudPaymentOrder> { return this.client.verifyOrder(input) }

  private publish(snapshot: AiCloudAccountSnapshot): AiCloudAccountSnapshot {
    this.runtimeCtx.emit('zerowall/account-updated', snapshot)
    return snapshot
  }
}

function required(value: string, label: string): string { const out = value.trim(); if (!out) throw new Error(`${label} is required.`); return out }
function normalizedEmail(value: string): string {
  const email = required(value, 'Email').toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('ACCOUNT_INVALID_EMAIL')
  return email
}
function requiredPassword(value: string): string { if (!value) throw new Error('Password is required.'); return value }
function parseSendCodeResult(body: string): number {
  const data = envelope(body)
  return Math.max(1, Math.floor(numberField(data, ['countdown', 'count_down', 'cooldown']) ?? 60))
}
function managedProviderId(groupId: string, modelId: string, protocol?: 'gemini'): string { return `zerowall-ai-cloud-${groupId}-${protocol ?? managedChatProtocol(modelId)}` }
function geminiChatGroup(group: Pick<AvailableGroup, 'name' | 'protocol' | 'protocolSource' | 'imageCapability'> | Pick<AiCloudGroup, 'groupName' | 'protocol' | 'protocolSource' | 'imageCapability'> | undefined): boolean {
  const name = group === undefined ? '' : 'name' in group ? group.name : group.groupName
  return group?.protocol === 'gemini' && group.protocolSource === 'group-type' && group.imageCapability !== true && !isImageGenerationGroup(name)
}
function modelBaseUrl(baseUrl: string, modelId: string): string {
  return managedChatProtocol(modelId) === 'messages' ? baseUrl : `${baseUrl}/v1`
}
function envelope(body: string): Record<string, unknown> { const root = JSON.parse(body) as Record<string, unknown>; return isRecord(root.data) ? root.data : root }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function stringField(value: Record<string, unknown>, names: string[]): string | undefined { for (const name of names) { const hit = value[name]; if (typeof hit === 'string' && hit.trim()) return hit.trim() } return undefined }
function numberField(value: Record<string, unknown>, names: string[]): number | undefined { const hit = stringField(value, names) ?? names.map((name) => value[name]).find((item) => typeof item === 'number'); const parsed = Number(hit); return Number.isFinite(parsed) ? parsed : undefined }
function booleanField(value: Record<string, unknown>, names: string[]): boolean { for (const name of names) { const hit = value[name]; if (typeof hit === 'boolean') return hit; if (hit === 1 || hit === '1' || hit === 'true') return true } return false }
function platformUserId(body: string): number | undefined {
  const data = envelope(body)
  const id = (isRecord(data.user) ? data.user : data).id
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined
}
function optionalAccessToken(body: string): string | undefined { return stringField(envelope(body), ['access_token', 'accessToken', 'token']) }
function accessToken(body: string): string { const token = optionalAccessToken(body); if (!token) throw new Error('AI Cloud returned no access token.'); return token }
function accountFunds(body: string): { balance: number; currency: string } { const data = envelope(body); const account = isRecord(data.user) ? data.user : isRecord(data.account) ? data.account : data; const balance = numberField(account, ['balance', 'credit', 'amount'])
  if (balance === undefined) throw new Error('ACCOUNT_BALANCE_UNAVAILABLE')
  return { balance, currency: stringField(account, ['currency', 'currency_code', 'unit']) ?? 'CNY' } }
function parsePublicConfig(body: string): AiCloudPublicConfig { const data = envelope(body); const recharge = stringField(data, ['rechargeUrl', 'recharge_url']); const lowBalanceThreshold = numberField(data, ['lowBalanceThreshold', 'low_balance_threshold']); return { registrationEnabled: booleanField(data, ['registrationEnabled', 'registration_enabled']), emailVerifyEnabled: booleanField(data, ['emailVerifyEnabled', 'email_verify_enabled']), invitationCodeEnabled: booleanField(data, ['invitationCodeEnabled', 'invitation_code_enabled']), captchaEnabled: ['captchaEnabled', 'captcha_enabled', 'turnstile_enabled', 'tencent_captcha_enabled', 'aliyun_captcha_enabled'].some(key => booleanField(data, [key])), passwordResetEnabled: booleanField(data, ['passwordResetEnabled', 'password_reset_enabled']), ...(recharge === undefined ? {} : { rechargeUrl: validateRechargeUrl(recharge) }), ...(lowBalanceThreshold === undefined ? {} : { lowBalanceThreshold }) } }
function validateRechargeUrl(raw: string): string { const url = new URL(raw); if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || !['aicodeme.cn', 'aicodeme.xyz'].some((root) => url.hostname === root || url.hostname.endsWith(`.${root}`))) throw new Error('AI Cloud returned an unsafe recharge URL.'); return raw }
function list(body: string): unknown[] {
  const root = JSON.parse(body) as unknown
  if (Array.isArray(root)) return root
  if (!isRecord(root)) throw new Error('INVALID_CATALOG_RESPONSE')
  const data = root.data
  if (Array.isArray(data)) return data
  if (isRecord(data) && Array.isArray(data.items)) return data.items
  if (Array.isArray(root.items)) return root.items
  throw new Error('INVALID_CATALOG_RESPONSE')
}
function availableGroups(body: string): AvailableGroup[] {
  return list(body).flatMap((item) => {
    if (!isRecord(item)) return []
    const id = Number(item.id)
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const rawProtocol = [item.protocol, item.group_type, item.groupType, item.provider_type, item.type, item.platform]
      .find(value => typeof value === 'string' && ['openai', 'openai-compatible', 'openai_images', 'gemini', 'gemini-native', 'google-gemini'].includes(value.trim().toLowerCase()))
    const protocol = normalizeImageProtocol(rawProtocol)
    const protocolSource: ImageProtocolSource = typeof rawProtocol === 'string' && ['openai', 'openai-compatible', 'openai_images', 'gemini', 'gemini-native', 'google-gemini'].includes(rawProtocol.trim().toLowerCase()) ? 'group-type' : 'openai-default'
    const imageCapability = item.image_capability === true || item.imageCapability === true || item.capability === 'image-generation' || item.capability === 'image_generation' || item.media_type === 'image' || item.platform === 'image' || item.platform === 'imagevideo' || isImageGenerationGroup(name)
    if (!Number.isSafeInteger(id) || id <= 0 || !name || unavailable(item)) return []
    const rawRate = item.effective_rate_multiplier ?? item.rate_multiplier
    const rate = typeof rawRate === 'number' ? rawRate : typeof rawRate === 'string' && rawRate.trim() ? Number(rawRate) : undefined
    return [{ id, name, protocol, protocolSource, ...(imageCapability ? { imageCapability: true } : {}),
      ...(typeof item.platform === 'string' ? { platform: item.platform } : {}),
      ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
      ...(rate !== undefined && Number.isFinite(rate) && rate >= 0 ? { rateMultiplier: rate } : {}),
    }]
  })
}
/** Legacy Sub2API model lists omit image capability flags. */
function isImageGenerationGroup(name: string): boolean { return /生图|图片|image[\s_-]*(?:generation|gen)(?:\b|_)/iu.test(name) }
function isKnownImageModel(id: string): boolean {
  return /^(?:gpt-image-|dall-e(?:-|$))|^gemini-.*(?:-image(?:-|$)|-nano-banana(?:-|$))/iu.test(id)
}
function unavailable(item: Record<string, unknown>): boolean {
  return [item.visible, item.available, item.enabled, item.is_visible, item.is_available, item.is_enabled].includes(false)
    || ['disabled', 'inactive', 'unavailable', 'closed', 'revoked', 'expired', 'deleted'].includes(String(item.status ?? '').trim().toLowerCase())
}

function existingKeys(body: string): ExistingKey[] {
  return list(body).flatMap(item => {
    if (!isRecord(item)) throw new Error('INVALID_KEY_CATALOG')
    const groupId = Number(item.group_id ?? (isRecord(item.group) ? item.group.id : undefined))
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return []
    const key = stringField(item, ['key', 'token', 'api_key'])
    return [{ groupId, disabled: unavailable(item), ...(key && !key.includes('***') ? { key } : {}) }]
  })
}
function createdKey(body: string): string { const key = stringField(envelope(body), ['key', 'token', 'api_key']); if (!key) throw new Error('AI Cloud created a key but returned no credential.'); return key }
function modelIds(body: string, groupId: number): string[] {
  const rows = list(body)
  const ids = new Set<string>()
  for (const item of rows) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) throw new Error('INVALID_MODEL_CATALOG')
    if (unavailable(item) || (item.group_id != null && Number(item.group_id) !== groupId)) continue
    ids.add(item.id.trim())
  }
  return [...ids]
}
function signedOut(gatewayBaseUrl?: string): AiCloudAccountSnapshot { return { status: 'signedOut', balanceFreshness: 'current', lowBalance: false, ...(gatewayBaseUrl === undefined ? {} : { gatewayBaseUrl }), models: [] } }
function modelCapacity(body: string, id: string, metadata: ModelMetadata): Partial<AiCloudManagedModel> {
  const data = JSON.parse(body).data
  const entry = Array.isArray(data) ? data.find((row: any) => row.id === id) : undefined
  const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0
  const context = entry?.context_window ?? entry?.contextWindow
  const output = entry?.max_output_tokens ?? entry?.maxOutputTokens
  const local = metadata.get(id)
  const resolvedContext = positive(context) ? context : local?.context
  const resolvedOutput = positive(output) ? output : local?.output
  const source = positive(context) || positive(output) ? 'gateway' as const : local === undefined ? undefined : 'models-dev' as const
  return {
    ...(positive(resolvedContext) ? { contextWindow: resolvedContext } : {}),
    ...(positive(resolvedOutput) ? { maxOutputTokens: resolvedOutput } : {}),
    ...(source === undefined ? {} : { capacitySource: source }),
  }
}
const REASONING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
function modelReasoning(body: string, id: string): Pick<AiCloudManagedModel, 'reasoningEfforts' | 'reasoningCapabilitySource'> {
  const value: unknown = JSON.parse(body)
  const rows = Array.isArray(value) ? value : isRecord(value) ? value.data : undefined
  const entry = Array.isArray(rows) ? rows.find(row => isRecord(row) && row.id === id) : undefined
  if (!isRecord(entry)) return {}
  const raw = entry.reasoning_efforts ?? entry.reasoningEfforts ?? entry.supported_reasoning_efforts
    ?? entry.supportedReasoningEfforts ?? entry.thinking_levels ?? entry.thinkingLevels
  if (!Array.isArray(raw)) return {}
  const efforts = raw.flatMap(item => {
    const level = typeof item === 'string' ? item.trim().toLowerCase() : isRecord(item) && typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''
    return REASONING_LEVELS.has(level) ? [level] : []
  })
  return { reasoningEfforts: [...new Set(efforts)], reasoningCapabilitySource: 'gateway' }
}
function modelQualities(body: string, id: string): string[] {
  const value = JSON.parse(body)
  const rows = Array.isArray(value) ? value : value.data
  const entry = Array.isArray(rows) ? rows.find((row: any) => row.id === id) : undefined
  return Array.isArray(entry?.qualities) ? entry.qualities.filter((quality: unknown): quality is string => typeof quality === 'string') : []
}
function modelImageCapability(body: string, id: string, imageGroup = false): { resolutions: string[]; aspectRatios: string[]; imageSizes: string[]; supportsImageEdit: boolean; supportsImageReferences: boolean; supportsImageMask: boolean; responseFormats: Array<'url' | 'b64_json'> } | undefined {
  const value = JSON.parse(body), rows = Array.isArray(value) ? value : value.data
  const entry = Array.isArray(rows) ? rows.find((row: any) => row.id === id) : undefined
  if (!isRecord(entry)) return undefined
  const capabilityValues = [entry.capability, entry.type, ...(Array.isArray(entry.capabilities) ? entry.capabilities : []), ...(Array.isArray(entry.modalities) ? entry.modalities : []), ...(Array.isArray(entry.output_modalities) ? entry.output_modalities : []), ...(Array.isArray(entry.supported_generation_methods) ? entry.supported_generation_methods : []), ...(Array.isArray(entry.supportedGenerationMethods) ? entry.supportedGenerationMethods : [])]
  const capabilities = capabilityValues.map((item: unknown) => String(item).trim().toLowerCase())
  const image = capabilities.some((item: string) => ['image', 'images', 'image_generation', 'image-generation', 'image_generation_edit', 'generatecontent', 'generate_content'].includes(item))
  const chat = capabilities.some(value => ['chat', 'text', 'text-generation'].includes(value))
  if (!image && !imageGroup && (chat || !isKnownImageModel(id))) return undefined
  const strings = (value: unknown): string[] => typeof value === 'string' && value.trim().length > 0 ? [value.trim()] : Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
  const operations = strings(entry.operations).map(value => value.toLowerCase())
  const imageConfig = isRecord(entry.image_config) ? entry.image_config : isRecord(entry.imageConfig) ? entry.imageConfig : {}
  const responseFormats = strings(entry.response_formats ?? entry.responseFormats ?? entry.response_format).map(value => value.toLowerCase()).filter((value): value is 'url' | 'b64_json' => value === 'url' || value === 'b64_json')
  return {
    resolutions: strings(entry.resolutions ?? entry.resolution ?? imageConfig.resolutions), aspectRatios: strings(entry.aspect_ratios ?? entry.aspectRatios ?? imageConfig.aspect_ratios ?? imageConfig.aspectRatios), imageSizes: strings(entry.image_sizes ?? entry.imageSizes ?? imageConfig.image_sizes ?? imageConfig.imageSizes ?? imageConfig.resolution),
    supportsImageEdit: entry.supports_image_edit === true || operations.includes('image_edit') || operations.includes('edit'),
    supportsImageReferences: entry.supports_image_references === true || operations.includes('image_edit') || operations.includes('edit') || entry.supports_references === true,
    supportsImageMask: entry.supports_image_mask === true || operations.includes('image_edit_mask'),
    responseFormats,
  }
}
function snapshot(session: StoredSession, freshness: 'current' | 'stale'): AiCloudAccountSnapshot { return { status: 'signedIn', supportsGroupRetry: true, supportsGroupCheck: true, email: session.email, balance: session.balance, currency: session.currency, ...(session.balanceUpdatedAt ? { balanceUpdatedAt: session.balanceUpdatedAt } : {}), balanceFreshness: freshness, gatewayBaseUrl: session.baseUrl, ...(session.catalogSource === undefined ? { catalogSource: 'cache' as const } : { catalogSource: session.catalogSource }), ...(session.credentialState === undefined ? {} : { credentialState: session.credentialState }), ...(session.lastCatalogSyncAt === undefined ? {} : { lastCatalogSyncAt: session.lastCatalogSyncAt }), ...(session.syncErrorCode === undefined ? {} : { syncErrorCode: session.syncErrorCode }), ...(session.groups ? { groups: session.groups } : {}), ...(session.rechargeUrl === undefined ? {} : { rechargeUrl: session.rechargeUrl }), lowBalance: freshness === 'current' && session.lowBalanceThreshold !== undefined && session.balance <= session.lowBalanceThreshold, models: session.models, mediaModels: session.mediaModels ?? [], ...(session.mediaSync ? { mediaSync: session.mediaSync } : {}), ...(session.modelSync ? { modelSync: session.modelSync } : {}) } }
function gatewayLabel(baseUrl: string): string { return baseUrl === DEFAULT_BASES[0] ? 'XYZ' : baseUrl.includes('hkcode.') ? 'HK' : 'CN' }
function supportedPaymentType(value: string): string | undefined {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'wechat' || normalized === 'wechat_pay') return 'wxpay'
  return ['alipay', 'alipay_direct', 'wxpay', 'wxpay_direct'].includes(normalized) ? normalized : undefined
}
function paymentOrderPayload(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('AI Cloud returned an invalid payment order.')
  const data = isRecord(value.data) ? value.data : undefined
  for (const candidate of [data?.order, data?.payment_order, data, value.order, value.payment_order, value]) {
    if (isRecord(candidate)) return candidate
  }
  throw new Error('AI Cloud returned an invalid payment order.')
}
function paymentOrder(value: Record<string, unknown>): AiCloudPaymentOrder {
  const id = Number(value.order_id ?? value.orderId ?? value.id)
  const amount = Number(value.amount ?? value.pay_amount ?? value.actual_amount ?? value.payment_amount)
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(amount)) throw new Error('AI Cloud returned an invalid payment order.')
  const outTradeNo = stringField(value, ['out_trade_no', 'outTradeNo']) ?? ''
  const status = (stringField(value, ['status', 'payment_status']) ?? 'PENDING').toUpperCase()
  const paymentType = stringField(value, ['payment_type', 'paymentType', 'channel']) ?? ''
  const rawPaymentUrl = stringField(value, ['payment_url', 'paymentUrl', 'pay_url', 'payUrl'])
  const paymentUrl = rawPaymentUrl === undefined ? undefined : validatePaymentUrl(rawPaymentUrl)
  const qrCode = stringField(value, ['qr_code', 'qrCode', 'code_url', 'codeUrl'])
  const createdAt = stringField(value, ['created_at', 'createdAt'])
  return { id, outTradeNo, status, amount, paymentType, ...(paymentUrl === undefined ? {} : { paymentUrl }), ...(qrCode === undefined ? {} : { qrCode }), ...(createdAt === undefined ? {} : { createdAt }) }
}
function paymentOrders(body: string): AiCloudPaymentOrder[] {
  const root = JSON.parse(body) as unknown
  const candidates = paymentOrderList(root)
  return candidates.flatMap((item) => { try { return isRecord(item) ? [paymentOrder(paymentOrderPayload(item))] : [] } catch { return [] } })
}
function paymentOrderList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (!isRecord(value)) return []
  for (const candidate of [value.data, value.orders, value.items, value.list]) {
    if (Array.isArray(candidate)) return candidate
    if (isRecord(candidate)) {
      for (const nested of [candidate.orders, candidate.items, candidate.list, candidate.records]) {
        if (Array.isArray(nested)) return nested
      }
    }
  }
  return []
}
function checkoutInfo(body: string, fallbackUrl?: string): AiCloudCheckoutInfo {
  const data = envelope(body)
  const methods = isRecord(data.methods) ? data.methods : undefined
  const rawTypes = data.payment_types ?? data.paymentTypes ?? data.channels ?? Object.keys(methods ?? {})
  const paymentTypes: string[] = []
  const methodMinimums: number[] = []
  for (const value of Array.isArray(rawTypes) ? rawTypes : []) {
    if (typeof value !== 'string') continue
    const type = supportedPaymentType(value)
    if (!type) continue
    const entry = methods?.[value] ?? methods?.[type]
    if (isRecord(entry)) {
      if (entry.available === false || entry.enabled === false) continue
      const minimum = numberField(entry, ['single_min', 'singleMin', 'minimum_amount', 'minimumAmount'])
      if (minimum !== undefined && minimum > 0) methodMinimums.push(minimum)
    }
    paymentTypes.push(type)
  }
  const configuredMinimum = numberField(data, ['global_min', 'globalMin', 'minimum_amount', 'minimumAmount', 'min_amount', 'minAmount'])
  const minimumAmount = Math.max(10, configuredMinimum ?? 0, ...methodMinimums)
  const rawRechargeUrl = stringField(data, ['recharge_url', 'rechargeUrl']) ?? fallbackUrl
  return {
    enabled: data.enabled !== false && data.available !== false && data.balance_disabled !== true && data.balanceDisabled !== true,
    minimumAmount,
    paymentTypes: [...new Set(paymentTypes)],
    ...(rawRechargeUrl === undefined ? {} : { rechargeUrl: validateRechargeUrl(rawRechargeUrl) }),
  }
}
function validatePaymentUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return raw
  } catch {
    return undefined
  }
}
// Gateway messages can echo submitted fields. Keep only known error categories across the remote API.
function errorMessage(status: number, body: string): string {
  if (/invalid or expired verification code|INVALID_VERIFY_CODE/i.test(body)) return 'invalid or expired verification code'
  if (/too many.*attempt|VERIFY_CODE_MAX_ATTEMPTS/i.test(body)) return 'VERIFY_CODE_MAX_ATTEMPTS'
  if (/too frequent|too many requests|rate.limit/i.test(body)) return 'HTTP 429'
  if (/email.*(?:already|exists)|EMAIL_EXISTS/i.test(body)) return 'EMAIL_EXISTS'
  if (/invalid.*credentials|incorrect.*password/i.test(body)) return 'Invalid credentials'
  if (/password reset is not|PASSWORD_RESET_DISABLED/i.test(body)) return 'PASSWORD_RESET_DISABLED'
  return `AI Cloud returned HTTP ${status}.`
}

export function apply(ctx: Context): void {
  ctx.use(ZeroWallAccountService)
}

export default { apply }

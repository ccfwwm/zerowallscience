import type { Context } from '@deepseek-ai/cordis'
import schema from '@deepseek-ai/schemastery'
import type { AdapterRegistrationHandle, LlmAdapter } from '@deepseek-ai/dsh-llm'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import {
  type PiAiAdapterOptions,
  type PiAiProviderProfile,
  type ResolvedPiAiProviderProfile,
} from '@deepseek-ai/dsh-llm-pi-ai'
import { managedChatProtocol } from '../../account/shared/types.js'
import { resolveManagedProfiles } from './profile-resolver.js'
import type { AccountSecretStore, AiCloudAccountSnapshot, AiCloudManagedModel } from '../../account/host/index.js'
import { DshSecretStore } from '../../secrets/host/index.js'
import { createHash } from 'node:crypto'
import { AiCloudMediaService } from './media.js'
import type { ManagedWireApi } from './session-compatibility.js'
import { ManagedPiAiAdapter, managedRetryPolicy } from './managed-adapter.js'
import { claudeReasoning } from './claude-reasoning.js'
import type { ZeroWallMedia } from '../shared/media.js'
export { AiCloudMediaService, normalizeGeminiImageSize } from './media.js'
export { downloadImageBytes } from './image-download.js'
export type { ZeroWallMedia, MediaRequest, MediaTask, MediaSelection } from '../shared/media.js'

const KEY_PREFIX = 'zerowall.ai-cloud.group.'
const ROUTE_PREFIX = 'zerowall-ai-cloud-'
const PREFERRED_GROUP_RATE = 0.3
const PREFERRED_MODEL = 'gpt-6.3-astra'
const DEFAULT_PROMPT_CACHE_TTL = '5m' as const

export type PromptCacheTtl = '5m' | '1h'

export interface Config {
  /** Prompt-cache TTL for managed Claude requests. */
  promptCacheTtl: PromptCacheTtl
}

export const Config = schema.object({
  promptCacheTtl: schema.union(['5m', '1h']).default(DEFAULT_PROMPT_CACHE_TTL),
})

interface AgentDefaultModelService {
  currentSelection(): ModelSelection
  saveSelection(next: ModelSelection): Promise<void>
}

interface AccountModelRefreshService {
  discoverModels(): Promise<AiCloudAccountSnapshot>
}

interface ManagedCredentialResolver {
  resolve(provider: string, model: string): Promise<string | undefined>
}

interface BiomniRouteDetails {
  api?: string
  provider: string
  model: string
  baseUrl?: string
  apiKey?: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentDefaultModel: AgentDefaultModelService
    zerowallCloudDefaults: AiCloudLlmController
    zerowallAiCloudCredentialResolver: ManagedCredentialResolver
    zerowallMedia: ZeroWallMedia
  }
}

export interface AiCloudLlmControllerOptions {
  secrets?: AccountSecretStore
  createAdapter?: (options: PiAiAdapterOptions) => LlmAdapter
  /** Prompt-cache TTL used by managed Claude routes. */
  promptCacheTtl?: PromptCacheTtl
}

function accountKey(snapshot: AiCloudAccountSnapshot): string | undefined {
  return snapshot.status === 'signedIn'
    ? createHash('sha256').update(JSON.stringify([snapshot.email?.toLowerCase(), snapshot.gatewayBaseUrl])).digest('hex') : undefined
}

export class AiCloudLlmController {
  private readonly secrets: AccountSecretStore
  private readonly adapter: LlmAdapter
  private readonly promptCacheTtl: PromptCacheTtl
  private profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> = new Map()
  private registration?: AdapterRegistrationHandle
  // A missing group key usually means the account catalog was restored without
  // its per-group credentials. Refresh lazily on the first request and share
  // the in-flight operation across concurrent model/tool calls. The cooldown
  // prevents a broken gateway from turning every request into a catalog storm.
  private credentialRefresh: Promise<void> | undefined
  private credentialRefreshAt = 0
  constructor(private readonly ctx: Context, options: AiCloudLlmControllerOptions = {}) {
    ctx.llm.registerConfigurableProviders([{ provider: 'zerowall-ai-cloud', displayName: 'ZeroWall AI 云平台', settingsNs: 'zerowall-ai-cloud', settingsPath: [] }])
    ctx.on('agent/created', ({ agent, source }) => {
      if (source !== 'resume' && source !== 'compact') return
      const selected = agent.model.current()
      if (!selected?.provider.startsWith(ROUTE_PREFIX) || selected.reasoningEffort !== 'minimal') return
      if (selected.model.toLowerCase().replace(/^openai\//u, '') !== PREFERRED_MODEL) return
      // Resume resolves the current adapter default before LLM validation and records the repair.
      agent.model.select({ provider: selected.provider, model: selected.model })
    })
    this.secrets = options.secrets ?? new DshSecretStore(ctx.credentials)
    this.promptCacheTtl = options.promptCacheTtl ?? DEFAULT_PROMPT_CACHE_TTL
    this.adapter = (options.createAdapter ?? ((adapterOptions) => new ManagedPiAiAdapter(adapterOptions)))({
      profiles: () => this.profiles,
      resolveApiKey: async (provider) => {
        const key = await this.routeCredential(provider)
        if (!key) {
          throw new LlmError(`ZeroWall AI Cloud has no credential for managed route "${provider}". Sign in again or refresh the account model list.`, 'MISSING_CREDENTIAL')
        }
        return key.trim()
      },
      // Managed routes are hand-declared API-key routes. Credentials stay in
      // the broker; if a restored session lost a group key, the account
      // catalog is refreshed once before failing the request.
      auth: {
        credentials: {
          read: async () => undefined,
          list: async () => [],
          modify: async () => { throw new Error('ZeroWall AI Cloud routes do not support provider-native login.') },
          delete: async () => {},
        },
        authContext: {
          env: async () => undefined,
          fileExists: async () => false,
        },
      },
      resolveAttachments: () => this.ctx.get('attachments'),
    })
    // Biomni executes through MCP but must use the exact route selected by
    // the active ZeroWall session. Keep this resolver narrow: credentials stay
    // in the broker and are returned only for the immediate tool call.
    this.ctx.provide('zerowallMcpRouteResolver', {
      resolve: async (provider: string, model: string): Promise<BiomniRouteDetails | undefined> => {
        if (!provider.startsWith(ROUTE_PREFIX) || !this.verified.get(provider)?.has(model)) return undefined
        const profile = this.profiles.get(provider)
        if (profile === undefined) return undefined
        let apiKey: string | undefined
        try {
          apiKey = await this.routeCredential(provider, model)
        } catch {
          // Route metadata remains useful while the secret store is unavailable.
        }
        const current = this.profiles.get(provider)
        if (!current || !this.verified.get(provider)?.has(model) || current.baseURL !== profile.baseURL || current.api !== profile.api) return undefined
        return {
          provider,
          model,
          ...(profile.api === undefined ? {} : { api: profile.api }),
          ...(profile.baseURL === undefined ? {} : { baseUrl: profile.baseURL }),
          ...(apiKey === undefined ? {} : { apiKey }),
        }
      },
    } as never)
    // The MCP plugin owns the public resolver name. Publish a separate
    // AI-Cloud-specific resolver so it can delegate here without replacing
    // the provider-agnostic resolver (and so lazy account refresh remains in
    // the account boundary).
    this.ctx.provide('zerowallAiCloudCredentialResolver', {
      resolve: (provider: string, model: string) => this.routeCredential(provider, model),
    } as never)
  }

  private accountOwner?: string
  private accountGeneration = 0
  private accountRevision?: number
  private readonly verified = new Map<string, Set<string>>()

  private async routeCredential(provider: string, model?: string): Promise<string | undefined> {
    const profile = this.profiles.get(provider)
    if (!profile || !provider.startsWith(ROUTE_PREFIX)) return undefined
    const generation = this.accountGeneration
    const active = () => {
      const current = this.profiles.get(provider)
      const available = this.verified.get(provider)
      return this.accountRevision === this.ctx.get('zerowallAccount')?.identityRevision?.()
        && available !== undefined && (model === undefined || available.has(model)) && generation === this.accountGeneration && current !== undefined
        && current.api === profile.api && current.baseURL === profile.baseURL
    }
    if (!active()) return undefined
    const name = KEY_PREFIX + groupIdOf(provider)
    let key = (await this.secrets.get(name))?.trim()
    if (!key && active()) {
      try {
        await this.refreshManagedCredentials()
      } catch {
        this.ctx.logger.warn('ZeroWall AI Cloud credential refresh failed.')
      }
      if (!active()) return undefined
      key = (await this.secrets.get(name))?.trim()
    }
    return active() && key ? key : undefined
  }

  private async refreshManagedCredentials(): Promise<void> {
    const now = Date.now()
    if (this.credentialRefresh !== undefined) return this.credentialRefresh
    if (now - this.credentialRefreshAt < 5_000) return

    let account: AccountModelRefreshService | undefined
    try {
      account = this.ctx.get('zerowallAccount') as AccountModelRefreshService
    } catch {
      // The account plugin may be disabled in a lightweight host. In that
      // case the normal broker/env resolver remains authoritative.
      return
    }
    if (account === undefined || typeof account.discoverModels !== 'function') return

    const refresh = account.discoverModels().then(() => {}).finally(() => {
      if (this.credentialRefresh !== refresh) return
      this.credentialRefreshAt = Date.now()
      this.credentialRefresh = undefined
    })
    this.credentialRefresh = refresh
    await refresh
  }

  /**
   * Replace managed routes and initialize or repair the deployment default from the same catalog.
   * @param snapshot - account catalog and pricing for the selected gateway.
   * @returns fulfillment after route registration and any default settings write.
   */
  async update(snapshot: AiCloudAccountSnapshot, discovered = true): Promise<void> {
    const owner = accountKey(snapshot)
    const revision = this.ctx.get('zerowallAccount')?.identityRevision?.()
    if (owner !== this.accountOwner || revision !== this.accountRevision) {
      this.accountRevision = revision
      this.accountGeneration++
      this.accountOwner = owner
      this.credentialRefresh = undefined
      this.credentialRefreshAt = 0
      this.profiles = new Map()
    }
    const chatModels = snapshot.models.filter(model => model.capability !== 'image-generation' && model.capability !== 'media')
    const next = snapshot.status === 'signedIn' ? managedProfiles(chatModels, this.promptCacheTtl) : new Map<string, ResolvedPiAiProviderProfile>()
    this.profiles = next
    this.verified.clear()
    for (const route of chatModels) {
      if (route.stale || !next.has(route.providerId)) continue
      const models = this.verified.get(route.providerId) ?? new Set<string>()
      models.add(route.modelId)
      this.verified.set(route.providerId, models)
    }
    const routes = [...next.keys()]
    if (this.registration === undefined) {
      if (routes.length === 0) {
        return
      }
      this.registration = this.ctx.llm.registerAdapter(routes, this.adapter)
    } else {
      this.registration.replace(routes)
    }
    if (snapshot.status !== 'signedIn') return
    const defaults = this.ctx.get('agentDefaultModel')
    if (!defaults) return
    const selected = defaults.currentSelection()
    const current = chatModels.find(model => model.providerId === selected.provider && model.modelId === selected.model)
    if (current && !current.stale && selected.reasoningEffort === 'minimal' && snapshot.modelSync?.status !== 'failed') {
      const { reasoning } = await this.ctx.llm.resolveModelInfo(selected.provider, selected.model)
      if (!reasoning?.efforts.some(level => level.id === selected.reasoningEffort)) {
        await this.persist(current, selected, next)
      }
      return
    }
    // Older catalogs assigned Codex and vendor-prefixed IDs to Chat Completions.
    // Preserve the exact model and group when the catalog corrects the protocol.
    if (!current && selected.provider.startsWith(ROUTE_PREFIX)) {
      const previous = /^zerowall-ai-cloud-([1-9]\d*)(?:-completions)?$/u.exec(selected.provider)
      const migrated = previous && chatModels.find(row => !row.stale && row.modelId === selected.model && row.groupId === previous[1]
        && (selected.provider === ROUTE_PREFIX + row.groupId || row.providerId === ROUTE_PREFIX + row.groupId + '-' + managedChatProtocol(row.modelId)))
      if (migrated && (await this.secrets.get(KEY_PREFIX + migrated.groupId))?.trim()) {
        await this.persist(migrated, selected, next, true)
        return
      }
    }
    if (!discovered) return
    const factory = (selected.provider === 'deepseek-official' && selected.model === 'deepseek-flash')
      || (selected.provider === 'deepseek' && selected.model === 'deepseek-chat')
    if (factory && this.hasSavedDefault()) return
    const missingAstra = selected.provider.startsWith(ROUTE_PREFIX) && !current && isAstra(selected.model)
      && snapshot.modelSync?.status === 'succeeded'
    if (!factory && !missingAstra && selected.provider && selected.model) return
    const rates = new Map(snapshot.groups?.map(group => [group.groupId, group.rateMultiplier]))
    const target = preferredDefaultModel(chatModels, rates)
    if (target && (await this.secrets.get(KEY_PREFIX + target.groupId))?.trim()) await this.persist(target, selected, next)
  }

  /** Explicit profile overrides, including a deliberate selection of the factory model. */
  hasSavedDefault(): boolean {
    const settings: { describe(options: { redactSecrets: true }): { ns: string; user?: unknown }[] } | undefined = this.ctx.get('settings')
    const user = settings?.describe({ redactSecrets: true }).find(row => row.ns === 'agent-default-model')?.user
    return typeof user === 'object' && user !== null && ('provider' in user || 'model' in user)
  }

  /** Select a current, authorized chat route without changing any existing Session. */
  async choose(snapshot: AiCloudAccountSnapshot, group: string, provider: string, model: string): Promise<void> {
    const target = snapshot.models.find(row => row.groupId === group && row.providerId === provider && row.modelId === model)
    const defaults = this.ctx.get('agentDefaultModel')
    if (!defaults || snapshot.status !== 'signedIn' || !target || target.stale || target.capability === 'image-generation'
      || target.capability === 'media' || !this.profiles.has(provider) || groupIdOf(provider) !== group) throw new Error('CLOUD_MODEL_UNAVAILABLE')
    const selected = defaults.currentSelection()
    const profiles = this.profiles
    if (!(await this.secrets.get(KEY_PREFIX + group))?.trim()) throw new Error('CLOUD_MODEL_UNAVAILABLE')
    await this.persist(target, selected, profiles)
  }

  private async persist(target: AiCloudManagedModel, selected: ModelSelection, profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>, keepEffort = false): Promise<void> {
    const defaults = this.ctx.get('agentDefaultModel')
    if (!defaults) throw new Error('CLOUD_DEFAULT_UNAVAILABLE')
    const { providerId: provider, modelId: model } = target
    const { reasoning } = await this.ctx.llm.resolveModelInfo(provider, model)
    const reasoningEffort = keepEffort && reasoning?.efforts.some(row => row.id === selected.reasoningEffort)
      ? selected.reasoningEffort : reasoning?.defaultEffort
    const selection = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
    if (sameSelection(defaults.currentSelection(), selection)) return
    if (this.profiles !== profiles || !sameSelection(defaults.currentSelection(), selected)
      || this.accountRevision !== this.ctx.get('zerowallAccount')?.identityRevision?.()) throw new Error('ACCOUNT_STATE_CHANGED')
    await defaults.saveSelection(selection)
    if (!sameSelection(defaults.currentSelection(), selection)) throw new Error('CLOUD_DEFAULT_NOT_SAVED')
    this.ctx.emit('llm/models-updated', provider)
  }
}

function sameSelection(a: ModelSelection, b: ModelSelection): boolean {
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort
}

function isAstra(model: string): boolean {
  return model.toLowerCase().replace(/^openai\//u, '') === PREFERRED_MODEL
}

function preferredDefaultModel(
  models: readonly AiCloudManagedModel[],
  rates: ReadonlyMap<string, number | undefined>,
): AiCloudManagedModel | undefined {
  const candidates = models.flatMap(model => {
    const rate = rates.get(model.groupId)
    return !model.stale && isAstra(model.modelId) && !model.providerId.endsWith('-gemini') && rate !== undefined
      && Number.isFinite(rate) && rate >= 0 ? [{ model, rate }] : []
  })
  candidates.sort((a, b) => Number(b.rate === PREFERRED_GROUP_RATE) - Number(a.rate === PREFERRED_GROUP_RATE)
    || a.rate - b.rate || a.model.providerId.localeCompare(b.model.providerId))
  return candidates[0]?.model
}

export const name = 'zerowall-ai-cloud-llm'
// The account service owns credential-backed model discovery. Declaring it as
// an injected dependency guarantees the restore call runs after the account
// face is mounted, instead of racing the first `llm.models()` request from
// the settings page.
export const inject = ['llm', 'zerowallAccount', 'credentials']

/** Register managed routes with the plugin's validated cache-retention setting.
 * @param ctx - The plugin context.
 * @param config - The validated AI Cloud configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const secrets = new DshSecretStore(ctx.credentials)
  const controller = new AiCloudLlmController(ctx, { secrets, promptCacheTtl: config.promptCacheTtl })
  ctx.provide('zerowallCloudDefaults', controller)
  const account = ctx.get('zerowallAccount')!
  let accountIdentityKnown = false, accountOwner: string | undefined, accountRevision: number | undefined
  const rememberAccount = (snapshot: AiCloudAccountSnapshot) => {
    accountIdentityKnown = true
    accountOwner = accountKey(snapshot)
    accountRevision = account.identityRevision?.()
  }
  ctx.on('zerowall/account-updated', (snapshot, discovered) => {
    const previousOwner = accountOwner
    const previousRevision = accountRevision
    rememberAccount(snapshot)
    if (discovered !== true && previousOwner === accountOwner && accountOwner && previousRevision === accountRevision) return
    return controller.update(snapshot, discovered === true)
  })
  const initialAccount = account.cached().then((snapshot) => {
    // A login, logout or gateway publication is newer than this bootstrap
    // request. Its late response must not restore an earlier owner or routes.
    if (accountIdentityKnown) return
    rememberAccount(snapshot)
    return controller.update(snapshot, false)
  })
  const media = new AiCloudMediaService(account, secrets)
  ctx.provide('zerowallMedia', media)
  void initialAccount
    .catch(() => {
      ctx.logger.warn('ZeroWall AI Cloud model routes could not be restored. Refresh the account model list.')
    })
}

function managedProfiles(models: readonly AiCloudManagedModel[], promptCacheTtl: PromptCacheTtl): Map<string, ResolvedPiAiProviderProfile> {
  const grouped = new Map<string, { api: ManagedWireApi; groupName: string; baseURL: string; models: Map<string, AiCloudManagedModel> }>()
  for (const model of models) {
    const groupId = groupIdOf(model.providerId)
    if (model.groupId !== groupId) throw new Error(`Managed route "${model.providerId}" does not match group "${model.groupId}".`)
    const api = managedApi(model.providerId, model.modelId)
    // The SDKs use different path conventions: Anthropic's client appends
    // `/v1/messages`, whereas OpenAI-compatible clients append `/responses`
    // or `/chat/completions` to the supplied base URL. Normalize both fresh
    // metadata and older persisted snapshots before registering the route.
    const baseURL = trustedBaseUrl(model.baseUrl, api)
    const current = grouped.get(model.providerId)
    if (current !== undefined && (current.api !== api || current.baseURL !== baseURL || current.groupName !== model.groupName)) {
      throw new Error(`Managed route "${model.providerId}" has inconsistent metadata.`)
    }
    const entry = current ?? { api, groupName: model.groupName, baseURL, models: new Map() }
    if (model.modelId.trim().length === 0) throw new Error(`Managed route "${model.providerId}" contains an empty model id.`)
    entry.models.set(model.modelId, model)
    grouped.set(model.providerId, entry)
  }

  const providers: Record<string, PiAiProviderProfile> = {}
  for (const [provider, entry] of grouped) {
    // Managed routes expose one gateway protocol per provider. Model-level
    // metadata is retained for catalog display, while the provider-level
    // value is required to construct the corresponding pi-ai transport.
    const api = entry.api
    providers[provider] = {
      displayName: `ZeroWall AI Cloud - ${entry.groupName}`,
      api,
      baseURL: entry.baseURL,
      ...(api === 'anthropic-messages' ? { cacheRetention: promptCacheTtl === '5m' ? 'short' : 'long' } : {}),
      compat: managedCompat(api),
      retryPolicy: managedRetryPolicy,
      // Model availability comes from the account catalog. Input modalities
      // stay part of the route contract; they are not discovered by making a
      // probe request to the provider.
      defaultInput: ['text', 'image'],
      models: [...entry.models.keys()].map(id => {
        const managedModel = entry.models.get(id)!
        return {
          id,
          name: id,
          api: managedApi(provider, id),
          input: ['text', 'image'],
          ...(managedModel.contextWindow ? { contextWindow: managedModel.contextWindow } : {}),
          ...(managedModel.maxOutputTokens ? { maxTokens: managedModel.maxOutputTokens } : {}),
          ...managedReasoning(id, managedModel.reasoningEfforts),
        }
      }),
    }
  }
  return resolveManagedProfiles(providers)
}

/**
 * Wire switches every managed route needs stated.
 *
 * The AI Cloud gateway is a private endpoint, so pi-ai's baseURL detection
 * recognizes nothing and answers as though the route were OpenAI itself. That
 * default sends the system prompt as `role: "developer"` to reasoning models,
 * which the gateway rejects, and attaches `strict` to every tool definition,
 * after which the gateway demands `required` on schemas that legitimately have
 * no required property (`get_goal` takes none). Both are stated here rather
 * than inferred. A route default no model on the route could read fails
 * resolution, and each managed route carries one protocol, so the block is
 * chosen per protocol: `anthropic-messages` states its own strict-tool switch,
 * while the OpenAI-shaped protocols take the developer-role and strict pair.
 */
function managedCompat(api: ReturnType<typeof managedApi>): NonNullable<PiAiProviderProfile['compat']> {
  if (api === 'anthropic-messages') return { supportsStrictTools: false }
  if (api === 'google-generative-ai') return {}
  return { supportsDeveloperRole: false, supportsStrictMode: false }
}

/** Select the wire family exposed by common managed model gateways. */
function managedApi(provider: string, modelId: string): ManagedWireApi {
  if (provider.endsWith('-gemini')) return 'google-generative-ai'
  const protocol = managedChatProtocol(modelId)
  if (protocol === 'responses') return 'openai-responses'
  if (protocol === 'messages') return 'anthropic-messages'
  return 'openai-completions'
}

function managedReasoning(modelId: string, declared?: readonly string[]): Pick<NonNullable<PiAiProviderProfile['models']>[number], 'reasoningEfforts' | 'compat'> {
  const id = modelId.toLowerCase().replace(/^(?:anthropic|openai)\//u, '')
  if (/^(?:claude|anthropic)/u.test(id)) return claudeReasoning(modelId)
  if (declared !== undefined) {
    const supported = [...new Set(declared.map(value => value.toLowerCase()).filter(value => ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)
      && !(id === 'gpt-6.3-astra' && value === 'minimal')))]
    if (supported.length === 0 || supported.every(value => value === 'off')) return {}
    return { reasoningEfforts: Object.fromEntries(supported.map(value => [value, value === 'off' ? null : value])) }
  }
  const isGpt = /^gpt-[5-9](?:\.\d+)?(?:[._-].*)?$/.test(id)
  // Legacy conversational lines carry no effort parameter at all; naming one
  // would dispatch a field the gateway rejects, so they are carved back out.
  const isLegacyGpt = /^gpt-[5-9](?:\.\d+)?[._-](?:chat|mini|nano|turbo|instruct)$/.test(id)
  const isDeepSeek = /(?:deepseek.*(?:reasoner|r1|v4)|(?:reasoner|r1).*deepseek)/.test(id)
  if ((!isGpt || isLegacyGpt) && !isDeepSeek) return {}
  if (isDeepSeek) {
    return {
      reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high', max: 'max' },
    }
  }
  const efforts = { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' } as const
  return { reasoningEfforts: efforts }
}

function groupIdOf(provider: string): string {
  if (!provider.startsWith(ROUTE_PREFIX)) throw new Error(`ZeroWall AI Cloud does not own provider route "${provider}".`)
  const match = /^zerowall-ai-cloud-([1-9]\d*)(?:-(?:responses|messages|completions|gemini))?$/u.exec(provider)
  if (match?.[1] === undefined) throw new Error(`Invalid ZeroWall AI Cloud provider route "${provider}".`)
  return match[1]
}

function trustedBaseUrl(raw: string, api: ManagedWireApi): string {
  const url = new URL(raw)
  const trustedHost = ['hkcode.aicodeme.xyz', 'code.aicodeme.xyz', 'code.aicodeme.cn'].includes(url.hostname)
  const path = url.pathname.replace(/\/+$/u, '')
  if (url.protocol !== 'https:' || !trustedHost || url.username || url.password || url.port || url.search || url.hash || !['', '/v1'].includes(path)) {
    throw new Error(`Managed model endpoint is not a trusted ZeroWall AI Cloud URL: ${raw}`)
  }
  const root = `${url.protocol}//${url.host}`
  if (api === 'anthropic-messages') return root
  if (api === 'google-generative-ai') return `${root}/v1beta`
  return `${root}/v1`
}

export default { name, inject, apply }



export { publicReferenceURL, normalizeMediaReferences } from './media-reference.js'

export type AiCloudAccountStatus = 'signedOut' | 'signedIn' | 'authExpired'
export type AiCloudBalanceFreshness = 'current' | 'stale'
export type AiCloudCatalogSource = 'cache' | 'remote'
export type AiCloudCredentialState = 'unknown' | 'cached' | 'missing' | 'invalid'
export type ImageProtocol = 'openai' | 'gemini'
export type ImageProtocolSource = 'group-type' | 'model-prefix' | 'openai-default'

/** Public group information returned by the account's selected gateway. */
export interface AiCloudGroup {
  groupId: string
  groupName: string
  /** Explicit group protocol; older cached snapshots may omit it and default to OpenAI. */
  protocol?: ImageProtocol
  protocolSource?: ImageProtocolSource
  imageCapability?: boolean
  platform?: string
  description?: string
  rateMultiplier?: number
}

export interface AiCloudGroupCatalog {
  gatewayBaseUrl?: string
  groups: AiCloudGroup[]
  routes: Array<{ providerId: string; groupId: string; modelId: string; stale?: boolean }>
}

/** Old snapshots can still name groups, without inventing a price or description. */
export function accountGroupCatalog(account: Pick<AiCloudAccountSnapshot, 'status' | 'gatewayBaseUrl' | 'groups' | 'models' | 'mediaModels'>): AiCloudGroupCatalog {
  if (account.status !== 'signedIn') return { groups: [], routes: [] }
  const groups = new Map((account.groups ?? []).map(group => [group.groupId, group]))
  for (const model of [...account.models, ...(account.mediaModels ?? [])]) {
    if (!groups.has(model.groupId)) groups.set(model.groupId, { groupId: model.groupId, groupName: model.groupName, protocol: model.imageProtocol ?? 'openai' })
  }
  return {
    ...(account.gatewayBaseUrl ? { gatewayBaseUrl: account.gatewayBaseUrl } : {}),
    groups: [...groups.values()],
    routes: account.models.map(({ providerId, groupId, modelId, stale }) => ({ providerId, groupId, modelId, ...(stale ? { stale: true } : {}) })),
  }
}

/**
 * Use the same wire family for provider IDs, credential lookup and request transport.
 * @param modelId - Gateway model name with an optional vendor prefix.
 * @returns The protocol suffix for a non-Gemini managed route.
 */
export function managedChatProtocol(modelId: string): 'responses' | 'messages' | 'completions' {
  const family = modelId.replace(/^(?:anthropic|openai)\//iu, '')
  if (/^(?:gpt|o[1-9]|chatgpt|codex)/iu.test(family)) return 'responses'
  if (/^(?:claude|anthropic)/iu.test(family)) return 'messages'
  return 'completions'
}

export function normalizeImageProtocol(value: unknown): ImageProtocol {
  return recognizedImageProtocol(value) ?? 'openai'
}

export function recognizedImageProtocol(value: unknown): ImageProtocol | undefined {
  if (typeof value !== 'string') return undefined
  const protocol = value.trim().toLowerCase()
  if (['gemini', 'gemini-native', 'google-gemini'].includes(protocol)) return 'gemini'
  if (['openai', 'openai-compatible', 'openai_images'].includes(protocol)) return 'openai'
  return undefined
}

type ImageGroupProtocolMetadata = { protocol?: ImageProtocol | undefined; protocolSource?: ImageProtocolSource | undefined; platform?: string | undefined }

export function explicitGroupImageProtocol(group: ImageGroupProtocolMetadata | undefined): ImageProtocol | undefined {
  if (!group) return undefined
  if (group.protocolSource === 'group-type') return recognizedImageProtocol(group.protocol) ?? recognizedImageProtocol(group.platform)
  // Old defaults must not override a recognized platform or the model fallback.
  return recognizedImageProtocol(group.platform) ?? (group.protocolSource === undefined ? recognizedImageProtocol(group.protocol) : undefined)
}

/** Explicit group type wins; otherwise use the model prefix, then OpenAI. */
export function resolveImageProtocol(modelId: string, group?: ImageGroupProtocolMetadata): { imageProtocol: ImageProtocol; imageProtocolSource: ImageProtocolSource } {
  const explicit = explicitGroupImageProtocol(group)
  if (explicit) return { imageProtocol: explicit, imageProtocolSource: 'group-type' }
  if (/^gemini/iu.test(modelId.trim())) return { imageProtocol: 'gemini', imageProtocolSource: 'model-prefix' }
  if (/^gpt/iu.test(modelId.trim())) return { imageProtocol: 'openai', imageProtocolSource: 'model-prefix' }
  return { imageProtocol: 'openai', imageProtocolSource: 'openai-default' }
}

export function imageQualityChoices(_modelId: string, declared: string[], _groupName?: string): string[] { return declared }

export function mediaModelIdentity(model: Pick<AiCloudMediaModel, 'providerId' | 'groupId' | 'modelId' | 'profileId'>): string {
  return JSON.stringify([model.providerId, model.groupId, model.modelId, model.profileId])
}

/** Repeated catalog rows must not create repeated choices; distinct profiles remain distinct. */
export function uniqueMediaModels<T extends AiCloudMediaModel>(models: T[]): T[] {
  return [...new Map(models.map(model => [mediaModelIdentity(model), model])).values()]
}

export interface AiCloudPublicConfig {
  registrationEnabled: boolean
  emailVerifyEnabled: boolean
  invitationCodeEnabled: boolean
  captchaEnabled: boolean
  passwordResetEnabled?: boolean
  rechargeUrl?: string
  lowBalanceThreshold?: number
}

export interface AiCloudManagedModel {
  providerId: string
  groupId: string
  groupName: string
  modelId: string
  baseUrl: string
  /** Capability exposed by the managed group. Image routes never enter chat. */
  capability?: 'chat' | 'image-generation' | 'media'
  imageProtocol?: ImageProtocol
  imageProtocolSource?: ImageProtocolSource
  resolutions?: string[]
  aspectRatios?: string[]
  imageSizes?: string[]
  supportsImageEdit?: boolean
  supportsImageReferences?: boolean
  supportsImageMask?: boolean
  /** Response formats explicitly declared by the upstream capability catalog. */
  imageResponseFormats?: Array<'url' | 'b64_json'>
  /** Explicit image quality choices for this group/model route. Empty means omit quality. */
  qualities?: string[]
  stale?: boolean
  contextWindow?: number
  maxOutputTokens?: number
  capacitySource?: 'gateway' | 'models-dev'
  /** Reasoning levels declared by the live model directory, in ascending order. */
  reasoningEfforts?: string[]
  /** Whether reasoningEfforts came from the gateway catalog or a family fallback. */
  reasoningCapabilitySource?: 'gateway' | 'family-fallback'
}
export interface AiCloudModelSync {
  checkedAt: string
  status: 'succeeded' | 'partial' | 'failed'
  groups: Array<{ groupId: string; groupName: string; status: 'succeeded' | 'failed'; count: number; checkedAt: string; lastSuccessAt?: string; error?: string }>
}

export interface AiCloudMediaModel extends AiCloudManagedModel {
  capability: 'media'
  profileId: string
  version: string
  mediaType: 'image' | 'video' | 'audio'
  operations: string[]
  referenceField?: string
  referenceShape?: string
  requestFormat?: 'legacy' | 'yunfei_multimodal' | 'v6k_url' | 'unified'
  duration: { mode?: string; values?: number[]; min?: number | null; max?: number | null; default?: number | null; required?: boolean }
  sizes: string[]
  resolutions: string[]
  aspectRatios: string[]
  qualities: string[]
  formats: string[]
  materials: Record<string, { formats?: string[]; reference_field?: string; max_count?: number | null; max_file_bytes?: number | null; max_duration_seconds?: string | null }>
  pollSeconds: number
  maxRequestBytes?: number
  observationSeconds?: number
}

export interface AiCloudAccountSnapshot {
  status: AiCloudAccountStatus
  /** The Host understands a read-only retry of failed model groups. */
  supportsGroupRetry?: boolean
  /** A startup catalog check can use existing keys without provisioning new ones. */
  supportsGroupCheck?: boolean
  /** A transient restore failure may be retried in the background; explicit logout and rejected credentials never opt in. */
  autoLoginRetryable?: boolean
  email?: string
  balanceUpdatedAt?: string
  balance?: number
  currency?: string
  balanceFreshness: AiCloudBalanceFreshness
  /** Whether this projection came from the encrypted local cache or a manual remote sync. */
  catalogSource?: AiCloudCatalogSource
  /** Last known state of the managed group credentials without exposing their values. */
  credentialState?: AiCloudCredentialState
  lastCatalogSyncAt?: string
  syncErrorCode?: string
  rechargeUrl?: string
  lowBalance: boolean
  /** Gateway selected for this account session. Public endpoint metadata only. */
  gatewayBaseUrl?: string
  groups?: AiCloudGroup[]
  models: AiCloudManagedModel[]
  modelSync?: AiCloudModelSync
  mediaModels?: AiCloudMediaModel[]
  mediaSync?: AiCloudModelSync
}

export interface AiCloudGateway {
  baseUrl: string
  label: string
  preferred: boolean
}

/** Public endpoint timing from an explicit, user-triggered probe. */
export interface AiCloudGatewayProbe extends AiCloudGateway {
  failure?: 'http' | 'timeout' | 'network'
  successes: number
  medianMs?: number
  status: 'ready' | 'partial' | 'failed'
}

export interface AiCloudLoginRequest { email: string; password: string; rememberPassword?: boolean }
export interface AiCloudSavedLogin { email: string; baseUrl: string; rememberPassword: true }
export interface AiCloudRegisterRequest { email: string; password: string; verificationCode: string; rememberPassword?: boolean; gatewayBaseUrl?: string }
export interface AiCloudSendCodeRequest { email: string; gatewayBaseUrl?: string }
export interface AiCloudSendCodeResult { countdown: number; gatewayBaseUrl: string }
export interface AiCloudForgotPasswordRequest { email: string; gatewayBaseUrl?: string }

export interface AiCloudPaymentOrder {
  id: number
  outTradeNo: string
  status: string
  amount: number
  paymentType: string
  paymentUrl?: string
  qrCode?: string
  createdAt?: string
}

export interface AiCloudCreateOrderRequest { amount: number; paymentType: string }
export interface AiCloudGetOrderRequest { orderId: number }
export interface AiCloudVerifyOrderRequest { outTradeNo: string }

export interface AiCloudCheckoutInfo {
  enabled: boolean
  minimumAmount: number
  paymentTypes: string[]
  rechargeUrl?: string
}

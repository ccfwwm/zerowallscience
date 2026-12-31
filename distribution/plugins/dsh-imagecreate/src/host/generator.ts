import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import type { ImageAttachmentRef, ImageMediaType, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import sharp from 'sharp'
import type { AccountSecretStore } from '@zerowall/dsh-plugin-ai-cloud/account'
import type { AiCloudAccountSnapshot, AiCloudManagedModel } from '@zerowall/dsh-plugin-ai-cloud/account-types'
import type { ImageGenerationQuality, ImageModelSelection } from '../shared/types.js'
import { AiCloudMediaService, downloadImageBytes, normalizeGeminiImageSize, type ZeroWallMedia, type MediaRequest } from '@zerowall/dsh-plugin-ai-cloud'
import type { AiCloudMediaModel } from '@zerowall/dsh-plugin-ai-cloud/account-types'
import { resolveImageProtocol } from '@zerowall/dsh-plugin-ai-cloud'
import { imageConcurrency, withImageSlot } from './image-concurrency.js'
import { imageCatalog } from './catalog.js'

type ImageReference = Extract<NonNullable<MediaRequest['mask']>, { base64: string }>
const MAX_INPUT_IMAGES = 16
const MAX_INPUT_IMAGE_BYTES = 50 * 1024 * 1024
const MAX_OUTPUT_IMAGE_BYTES = 64 * 1024 * 1024
// `auto` is the transport fallback when no image settings service is
// available. The image settings service supplies the configured default.
const DEFAULT_IMAGE_QUALITY: ImageGenerationQuality = 'auto'

const IMAGE_MEDIA_TYPES: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

const SHARP_MEDIA_TYPES: Readonly<Record<string, ImageMediaType>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export interface GenerateImageInput {
  prompt: string
  outputPath: string
  model?: string
  size?: string
  quality?: ImageGenerationQuality
  aspectRatio?: string
  imageSize?: string
  /** Conversation tools must ask for a missing size before a billable request. */
  requireSize?: boolean
  overwrite?: boolean
  concurrency?: number
}

export interface EditImageInput extends GenerateImageInput {
  inputPaths: string[]
  maskPath?: string
  /** Copy protected source pixels back after the provider returns. */
  preserveOutsideMask?: boolean
}

export interface ImageAttachmentValue {
  attachmentId: string
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  name?: string
}

export interface GenerateImageResult {
  path: string
  model: string
  providerId: string
  groupId: string
  bytes: number
  requestedSize: ImageSize
  requestedAspectRatio?: string
  requestedImageSize?: string
  actualWidth: number
  actualHeight: number
  quality: ImageGenerationQuality
  /** The quality requested at the API boundary (kept separate for audits). */
  requestedQuality: ImageGenerationQuality
  /** Provider-reported quality; never infer it from the request. */
  actualQuality: ImageGenerationQuality | 'unreported'
  revisedPrompt?: string
  image?: ImageAttachmentValue
  /** Stable attachment name used by cross-plugin consumers. */
  attachment?: ImageAttachmentValue
  previewWarning?: string
  sha256?: string
  receiptPath?: string
  promptHash?: string
  inputImageHashes?: string[]
  cached?: boolean
  resumedDownload?: boolean
  responseFormat?: 'url' | 'b64_json'
  timings?: { providerMs: number; downloadMs: number; processingMs: number; totalMs: number }
  downloadTransport?: 'single' | 'range'
  maskProtection?: { sourceSha256: string; maskSha256: string; protectedPixels: number; editablePixels: number }
}

export interface AccountReader { identityRevision?(): number; current(): Promise<AiCloudAccountSnapshot> }
export interface ImageAttachmentWriter { saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> }
export interface AiCloudImageGeneratorOptions {
  secrets: AccountSecretStore
  /** Isolated storage root for embedded consumers and tests. */
  mediaCacheDir?: string
  account: AccountReader
  fetch?: typeof fetch
  attachments?: () => ImageAttachmentWriter | undefined
  imageModel?: () => Promise<ImageModelSelection | undefined>
  imageQuality?: () => Promise<ImageGenerationQuality | undefined>
  media?: ZeroWallMedia
  retryDelayMs?: number
  /** Total CDN transfer budget; slow transfers use ranges before this expires. */
  downloadTimeoutMs?: number
}

export type ImageSize = 'auto' | `${number}x${number}`

type ImageRequestOptions = {
  size: ImageSize
  quality: ImageGenerationQuality
  aspectRatio?: string
  imageSize?: string
  resolution?: string
}

/** Public image route metadata without credentials or provider requests. */
export type ImageConfiguration = {
  model: string
  providerId: string
  groupId: string
  groupName: string
  protocol: string
  protocolSource: string
  configuredQuality: ImageGenerationQuality
  defaults?: ImageRequestOptions
  configurationWarning?: string
  capabilities: { sizes: string[]; resolutions: string[]; imageSizes: string[]; aspectRatios: string[]; qualities: string[]; qualitiesAreAdvisory: boolean; supportsImageMask: boolean }
}

interface InspectedImage {
  path: string
  data: Uint8Array
  mediaType: ImageMediaType
  width: number
  height: number
  hasAlpha: boolean
}

export class AiCloudImageGenerator {
  private readonly outputLocks = new Map<string, Promise<unknown>>()

  private async withOutputLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.outputLocks.get(key) ?? Promise.resolve()
    const operation = previous.catch(() => undefined).then(action)
    this.outputLocks.set(key, operation)
    try { return await operation } finally {
      if (this.outputLocks.get(key) === operation) this.outputLocks.delete(key)
    }
  }

  private readonly fetcher: typeof fetch
  private snapshot?: AiCloudAccountSnapshot
  private owner = new AbortController()
  private accountRevision?: number
  private readonly media: ZeroWallMedia
  private readonly responseInfo = new WeakMap<Response, { providerMs: number; downloadMs?: number; pendingKey?: string; resumed?: boolean }>()

  constructor(private readonly options: AiCloudImageGeneratorOptions) {
    this.fetcher = options.fetch ?? fetch
    this.accountRevision = options.account.identityRevision?.()
    this.media = options.media ?? new AiCloudMediaService({ current: () => options.account.current(), discoverModels: () => options.account.current() }, options.secrets, { ...(options.fetch ? { fetch: options.fetch } : {}), ...(options.mediaCacheDir?{cacheDir:options.mediaCacheDir}:{}) })
  }

  update(snapshot: AiCloudAccountSnapshot): void {
    const revision = this.options.account.identityRevision?.()
    if (snapshot.status !== 'signedIn' || revision !== this.accountRevision ||
        (this.snapshot && (snapshot.email !== this.snapshot.email || snapshot.gatewayBaseUrl !== this.snapshot.gatewayBaseUrl))) {
      this.owner.abort(new Error('IMAGE_ACCOUNT_CHANGED'))
      this.owner = new AbortController()
    }
    this.accountRevision = revision
    this.snapshot = snapshot
  }

  private checkOwner(signal?: AbortSignal): void {
    signal?.throwIfAborted()
    // The account starts switching before the replacement catalog is published.
    if (this.accountRevision !== this.options.account.identityRevision?.()) throw new Error('IMAGE_ACCOUNT_CHANGED')
  }

  private ownerSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.owner.signal]) : this.owner.signal
  }

  /** Resolve the exact quality value that must be sent to the image API. */
  async resolveQuality(explicit?: ImageGenerationQuality): Promise<ImageGenerationQuality> {
    return this.resolveConfiguredQuality(explicit, await this.readImageQuality())
  }

  async generate(input: GenerateImageInput, cwd: string, signal?: AbortSignal): Promise<GenerateImageResult> {
    signal = this.ownerSignal(signal)
    const concurrency = imageConcurrency(input.concurrency)
    return this.withOutputLock(`image:${resolve(cwd, input.outputPath)}`, () => withImageSlot(concurrency, () => this.generateOnce(input, cwd, signal), signal))
  }
  private async generateOnce(input: GenerateImageInput, cwd: string, signal?: AbortSignal): Promise<GenerateImageResult> {
    const prompt = nonEmptyPrompt(input.prompt)
    const workspace = await workspaceRoot(cwd)
    const target = await safeOutputPath(workspace, input.outputPath, true)
    const imageModel = await this.readImageModel()
    const model = await this.resolveModelWithSelection(input.model, imageModel)
    const options = await this.resolveRequestOptions(model, input, imageModel)
    const { size, quality: requestQuality } = options
    const requestHash = this.requestHash('generate', model, prompt, size, requestQuality, []) + createHash('sha256').update(JSON.stringify({ protocol: model.imageProtocol, options })).digest('hex')
    const cached = await this.cached(target, requestHash, signal)
    if (cached) return cached
    await safeOutputPath(workspace, input.outputPath, input.overwrite ?? false)
    try {
    this.checkOwner(signal)
    const response = await this.imageResponse(model, { prompt, ...options, requestId: 'image-' + createHash('sha256').update(target + requestHash).digest('hex') }, signal)
    this.checkOwner(signal)
    const result = await this.finishResponse(response, workspace, target, model, size, requestQuality, input.overwrite ?? false, signal)
    if (options.aspectRatio) result.requestedAspectRatio = options.aspectRatio
    if (options.imageSize) result.requestedImageSize = options.imageSize
    return await this.receipt(result, prompt, [], workspace, requestHash)
    } catch (error) {
      await this.recordFailure(workspace, target, { operation: 'generate_image', prompt, model: model.modelId, providerId: model.providerId, groupId: model.groupId, ...options, inputImageHashes: [] }, error)
      throw error
    }
  }

  async edit(input: EditImageInput, cwd: string, signal?: AbortSignal): Promise<GenerateImageResult> {
    signal = this.ownerSignal(signal)
    const concurrency = imageConcurrency(input.concurrency)
    return this.withOutputLock(`image:${resolve(cwd, input.outputPath)}`, () => withImageSlot(concurrency, () => this.editOnce(input, cwd, signal), signal))
  }
  private async editOnce(input: EditImageInput, cwd: string, signal?: AbortSignal): Promise<GenerateImageResult> {
    const prompt = nonEmptyPrompt(input.prompt)
    if (!Array.isArray(input.inputPaths) || input.inputPaths.length === 0) {
      throw new Error('input_paths must contain at least one image')
    }
    if (input.inputPaths.length > MAX_INPUT_IMAGES) {
      throw new Error(`input_paths accepts at most ${MAX_INPUT_IMAGES} images`)
    }

    const workspace = await workspaceRoot(cwd)
    const target = await safeOutputPath(workspace, input.outputPath, true)
    const images: InspectedImage[] = []
    for (let index = 0; index < input.inputPaths.length; index += 1) {
      images.push(await inspectInputImage(workspace, input.inputPaths[index]!, `input_paths[${index}]`, signal))
    }
    const maskPath = input.maskPath?.trim()
    const requestedMask = maskPath === undefined || maskPath.length === 0
      ? undefined
      : await inspectInputImage(workspace, maskPath, 'mask_path', signal)
    // Models sometimes echo the primary image path into mask_path for a
    // whole-image edit. The source image is not an alpha mask, so omit it.
    const mask = requestedMask !== undefined && !sameImagePath(requestedMask.path, images[0]!.path)
      ? requestedMask
      : undefined
    if (mask !== undefined) validateMask(mask, images[0]!)
    if (input.preserveOutsideMask && !mask) throw new Error('IMAGE_MASK_REQUIRED: protected local edits require an independent alpha mask.')

    const imageModel = await this.readImageModel()
    const model = await this.resolveModelWithSelection(input.model, imageModel)
    const options = await this.resolveRequestOptions(model, input, imageModel)
    const { size, quality: requestQuality } = options
    if (input.preserveOutsideMask && size !== 'auto' && size !== `${images[0]!.width}x${images[0]!.height}`) throw new Error('IMAGE_MASK_SIZE_MISMATCH: protected local edits must retain the source dimensions.')
    const requestHash = this.requestHash('edit', model, prompt, size, requestQuality, images.map(image => image.data), mask?.data) + createHash('sha256').update(JSON.stringify({ protocol: model.imageProtocol, options, ...(input.preserveOutsideMask ? { preserveOutsideMask: true } : {}) })).digest('hex')
    const cached = await this.cached(target, requestHash, signal)
    if (cached) return cached
    await safeOutputPath(workspace, input.outputPath, input.overwrite ?? false)
    try {
    this.checkOwner(signal)
    const response = await this.imageResponse(model, { prompt, ...options, requestId: 'image-' + createHash('sha256').update(target + requestHash).digest('hex'), references: images.map(image => ({ mediaType: image.mediaType, base64: Buffer.from(image.data).toString('base64'), name: basename(image.path) })), ...(mask ? { mask: { mediaType: mask.mediaType, base64: Buffer.from(mask.data).toString('base64') } } : {}) }, signal)
    this.checkOwner(signal)
    const result = await this.finishResponse(response, workspace, target, model, size, requestQuality, input.overwrite ?? false, signal, input.preserveOutsideMask ? { source: images[0]!.data, mask: mask!.data } : undefined)
    if (options.aspectRatio) result.requestedAspectRatio = options.aspectRatio
    if (options.imageSize) result.requestedImageSize = options.imageSize
    return await this.receipt(result, prompt, images.map(image => image.data), workspace, requestHash)
    } catch (error) {
      await this.recordFailure(workspace, target, { operation: 'edit_image', prompt, model: model.modelId, providerId: model.providerId, groupId: model.groupId, ...options, inputPaths: images.map(image => image.path), inputImageHashes: images.map(image => createHash('sha256').update(image.data).digest('hex')) }, error)
      throw error
    }
  }

  private async recordFailure(workspace: string, output: string, request: object, error: unknown): Promise<void> {
    const path = await safeOutputPath(workspace, output + '.generation.failed.json', true, '.json')
    await atomicWrite(workspace, path, Buffer.from(JSON.stringify({ schemaVersion: 1, output, request, reason: errorMessage(error).slice(0, 1000), createdAt: new Date().toISOString() }, null, 2)), true)
  }

  private requestHash(operation: string, model: AiCloudManagedModel, prompt: string, size: ImageSize, quality: ImageGenerationQuality, inputs: Uint8Array[], mask?: Uint8Array): string {
    const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
    return digest(Buffer.from(JSON.stringify({ operation, model: model.modelId, provider: model.providerId, group: model.groupId, endpoint: model.baseUrl, prompt, size, quality, inputs: inputs.map(digest), mask: mask ? digest(mask) : null })))
  }
  private async cached(target: string, requestHash: string, signal?: AbortSignal): Promise<GenerateImageResult | undefined> {
    this.checkOwner(signal)
    try {
      const receipt = JSON.parse(await readFile(target + '.generation.json', 'utf8'))
      if (receipt.requestHash !== requestHash) return undefined
      const bytes = await readFile(target)
      if (createHash('sha256').update(bytes).digest('hex') !== receipt.sha256) return undefined
      const metadata = await sharp(bytes).metadata()
      if (metadata.width !== receipt.actualWidth || metadata.height !== receipt.actualHeight) return undefined
      const { prompt: _prompt, createdAt: _createdAt, requestHash: _requestHash, mediaType: _mediaType, ...result } = receipt
      this.checkOwner(signal)
      // Attachment stores are session/runtime scoped. Refresh the reference.
      delete result.image; delete result.attachment
      const attachments = this.options.attachments?.()
      if (attachments) { const ref = await attachments.saveImage({ data: bytes, mediaType: 'image/png', name: basename(target) }); result.image = attachmentValue(ref); result.attachment = result.image }
      this.checkOwner(signal)
      return { ...result, path: target, cached: true }
    } catch {
      this.checkOwner(signal)
      return undefined
    }
  }
  private async receipt(result: GenerateImageResult, prompt: string, inputs: Uint8Array[], workspace: string, requestHash: string): Promise<GenerateImageResult> {
    const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
    const receiptPath = result.path + '.generation.json'
    const enriched = { ...result, sha256: hash(await readFile(result.path)), receiptPath, promptHash: hash(prompt), inputImageHashes: inputs.map(hash) }
    const target = await safeOutputPath(workspace, receiptPath, true, '.json')
    await atomicWrite(workspace, target, Buffer.from(JSON.stringify({ ...enriched, requestHash, mediaType: 'image/png', prompt, createdAt: new Date().toISOString() }, null, 2)), true)
    return enriched
  }

  async resolveModel(requested?: string): Promise<AiCloudManagedModel> {
    return this.resolveModelWithSelection(requested, await this.readImageModel())
  }

  /** Public metadata only: no credentials, network generation or settings writes. */
  async describeConfiguration(): Promise<ImageConfiguration> {
    const selection = await this.readImageModel()
    const model = await this.resolveModelWithSelection(undefined, selection)
    let defaults: ImageRequestOptions | undefined
    let configurationWarning: string | undefined
    try { defaults = await this.resolveRequestOptions(model, { prompt: '', outputPath: '' }, selection) }
    catch (error) { configurationWarning = errorMessage(error) }
    return {
      model: model.modelId, providerId: model.providerId, groupId: model.groupId, groupName: model.groupName,
      protocol: model.imageProtocol ?? 'openai', protocolSource: model.imageProtocolSource ?? 'openai-default',
      configuredQuality: await this.readImageQuality() ?? DEFAULT_IMAGE_QUALITY,
      ...(defaults ? { defaults: { ...defaults } } : {}), ...(configurationWarning ? { configurationWarning } : {}),
      capabilities: {
        sizes: model.capability === 'media' ? (model as AiCloudMediaModel).sizes : (model.resolutions ?? []).filter(value => /^\d+x\d+$/u.test(value)),
        resolutions: model.resolutions ?? [], imageSizes: model.imageSizes ?? [], aspectRatios: model.aspectRatios ?? [],
        qualities: model.qualities ?? [], qualitiesAreAdvisory: true,
        supportsImageMask: model.supportsImageMask === true,
      },
    }
  }

  private async resolveModelWithSelection(requested: string | undefined, configured: ImageModelSelection | undefined): Promise<AiCloudManagedModel> {
    const owner = this.owner.signal
    const snapshot = this.snapshot ?? await this.options.account.current()
    this.checkOwner(owner)
    this.snapshot = snapshot
    if (snapshot.status !== 'signedIn') throw new Error('请先登录 ZeroWall AI Cloud，再生成演示文稿视觉。')
    const groups = new Map((snapshot.groups ?? []).map(group => [group.groupId, group]))
    const imageModels = imageCatalog(snapshot).map(model => {
      return { ...model, ...resolveImageProtocol(model.modelId, groups.get(model.groupId) ?? { protocol: model.imageProtocol, protocolSource: model.imageProtocolSource }) }
    })
    const selectedCandidates = configured?.modelId
      ? imageModels.filter(candidate => candidate.modelId === configured.modelId
        && candidate.providerId === configured.providerId && candidate.groupId === configured.groupId && (!configured.profileId || ('profileId' in candidate && candidate.profileId === configured.profileId)))
      : []
    const selected = selectedCandidates.length === 1 ? selectedCandidates[0] : undefined
    if (configured?.modelId) {
      if (selected) return selected
      throw new Error('已保存的生图模型能力配置已失效，请在“生图插件配置”中刷新目录并重新选择。')
    }
    const requestedId = requested?.trim()
    if (requestedId) {
      const candidates = imageModels.filter(model => model.modelId === requestedId)
      if (candidates.length > 1) throw new Error('该模型有多套能力配置，请在生图插件配置中选择具体配置。')
      const candidate = candidates[0]
      if (candidate) return candidate
      throw new Error(`当前账户没有可用的 ${requestedId} 生图模型，请在“生图插件配置”中刷新或选择生图模型。`)
    }
    if (selected) return selected
    throw new Error('请在生图插件配置中选择图片能力目录列出的模型；旧版本名称含“图片”或“生图”的分组需要刷新目录后重选。')
  }

  private async submitImage(url: string, headers: Record<string, string>, body: string | FormData, signal?: AbortSignal): Promise<{ response: Response; payload?: unknown }> {
    this.checkOwner(signal)
    try {
      const response = await this.fetcher(url, { method: 'POST', headers, body, redirect: 'error', ...(signal ? { signal } : {}) })
      return response.ok ? { response, payload: await response.json() } : { response }
    } catch {
      this.checkOwner(signal)
      // Transport and JSON parser messages can contain the signed image URL or a request header.
      throw new Error('IMAGE_SUBMISSION_UNCERTAIN 请先在平台确认生成记录，避免重复提交。')
    }
  }

  private async imageResponse(model: AiCloudManagedModel, input: ImageRequestOptions & { prompt: string; requestId: string; references?: ImageReference[]; mask?: ImageReference }, signal?: AbortSignal): Promise<Response> {
    if (model.capability === 'media') return this.mediaResponse(model as AiCloudMediaModel, input, signal)
    if (model.imageProtocol === 'gemini') return this.geminiResponse(model, input, signal)
    const url = this.assertTrustedGateway(model)
    // The saved image selection is authoritative for this exact route.
    const key = await this.options.secrets.get(`zerowall.ai-cloud.group.${model.groupId}`)
    this.checkOwner(signal)
    if (!key?.trim()) throw new Error('IMAGE_CREDENTIAL_UNAVAILABLE: 请刷新账号。')
    const pendingKey = `zerowall.ai-cloud.image-pending.${input.requestId}`
    const owner = createHash('sha256').update(key.trim()).digest('hex')
    const pending = await this.pendingResponse(pendingKey, owner)
    this.checkOwner(signal)
    if (pending) return pending
    const headers: Record<string, string> = { authorization: `Bearer ${key.trim()}`, 'Idempotency-Key': input.requestId }
    // Do not infer wire details from group names or model IDs. If a gateway
    // declares a preferred response format in its capability catalog, callers
    // may add that field here; otherwise the route's native default is used.
    const responseFormat = model.imageResponseFormats?.length === 1 ? model.imageResponseFormats[0] : undefined
    const parameters = {
      model: model.modelId,
      prompt: input.prompt,
      ...(input.size === 'auto' && input.resolution ? {} : { size: input.size }),
      ...(input.resolution ? { resolution: input.resolution } : {}),
      ...(input.size === 'auto' && input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
      quality: input.quality,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    }
    let body: string | FormData
    const editing = Boolean(input.references?.length)
    if (editing) {
      body = new FormData()
      for (const [name, value] of Object.entries(parameters)) body.set(name, value)
      for (const image of input.references!) body.append('image[]', new Blob([Buffer.from(image.base64, 'base64')], { type: image.mediaType }), image.name ?? 'reference.png')
      if (input.mask) body.set('mask', new Blob([Buffer.from(input.mask.base64, 'base64')], { type: input.mask.mediaType }), 'mask.png')
    } else { headers['content-type'] = 'application/json'; body = JSON.stringify(parameters) }
    const started = performance.now()
    {
      const { response: raw, payload } = await this.submitImage(`${url.origin}/v1/images/${editing ? 'edits' : 'generations'}`, headers, body, signal)
      if (!raw.ok) return raw
      const providerMs = Math.round(performance.now() - started)
      const hasUrl = isRecord(payload) && Array.isArray(payload.data) && isRecord(payload.data[0]) && typeof payload.data[0].url === 'string' && !payload.data[0].b64_json
      // URLs can contain private signatures. Keep recovery state in the
      // encrypted credential store, never in the workspace failure receipt.
      if (hasUrl) await this.options.secrets.set(pendingKey, JSON.stringify({ owner, payload, providerMs }))
      const response = new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } })
      this.responseInfo.set(response, { providerMs, ...(hasUrl ? { pendingKey } : {}) })
      return response
    }
  }

  private async pendingResponse(pendingKey: string, owner: string): Promise<Response | undefined> {
    const pending = await this.options.secrets.get(pendingKey)
    if (!pending) return undefined
    let saved: { owner?: string; payload?: unknown; providerMs?: number }
    try { saved = JSON.parse(pending) } catch { throw new Error('IMAGE_PENDING_INVALID: 已生成结果记录损坏，请先检查原请求。') }
    if (saved.owner !== owner) throw new Error('IMAGE_PENDING_ACCOUNT_MISMATCH: 请使用原账号恢复下载。')
    const response = new Response(JSON.stringify(saved.payload), { headers: { 'content-type': 'application/json' } })
    this.responseInfo.set(response, { providerMs: saved.providerMs ?? 0, pendingKey, resumed: true })
    return response
  }

  private async geminiResponse(model: AiCloudManagedModel, input: { prompt: string; size: ImageSize; quality: ImageGenerationQuality; requestId: string; aspectRatio?: string; imageSize?: string; references?: ImageReference[]; mask?: ImageReference }, signal?: AbortSignal): Promise<Response> {
    const url = this.assertTrustedGateway(model)
    const key = await this.options.secrets.get(`zerowall.ai-cloud.group.${model.groupId}`)
    this.checkOwner(signal)
    if (!key?.trim()) throw new Error('IMAGE_CREDENTIAL_UNAVAILABLE: 请刷新账号。')
    if (input.mask && model.supportsImageMask !== true) throw new Error('IMAGE_GEMINI_MASK_UNSUPPORTED: 当前 Gemini 分组未声明支持蒙版。')
    const pendingKey = `zerowall.ai-cloud.image-pending.${input.requestId}`
    const owner = createHash('sha256').update(key.trim()).digest('hex')
    const pending = await this.pendingResponse(pendingKey, owner)
    this.checkOwner(signal)
    if (pending) return pending
    const parts: Record<string, unknown>[] = [{ text: input.prompt }]
    for (const reference of input.references ?? []) parts.push({ inlineData: { mimeType: reference.mediaType, data: reference.base64 } })
    if (input.mask) parts.push({ inlineData: { mimeType: input.mask.mediaType, data: input.mask.base64 } })
    const imageConfig: Record<string, unknown> = {}
    if (input.aspectRatio) imageConfig.aspectRatio = input.aspectRatio
    if (input.imageSize) imageConfig.imageSize = input.imageSize
    const generationConfig: Record<string, unknown> = { candidateCount: 1, responseModalities: ['IMAGE', 'TEXT'], ...(Object.keys(imageConfig).length ? { imageConfig } : {}) }
    const started = performance.now()
    const { response: raw, payload: value } = await this.submitImage(
      `${url.origin}/v1beta/models/${encodeURIComponent(model.modelId)}:generateContent`,
      { authorization: `Bearer ${key.trim()}`, 'content-type': 'application/json', 'Idempotency-Key': input.requestId },
      JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }), signal,
    )
    if (!raw.ok) return raw
    const data = []
    for (const candidate of isRecord(value) && Array.isArray(value.candidates) ? value.candidates : []) {
      if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) continue
      for (const part of candidate.content.parts) {
        if (!isRecord(part)) continue
        if (isRecord(part.inlineData) && typeof part.inlineData.data === 'string') data.push({ b64_json: part.inlineData.data, mime_type: part.inlineData.mimeType })
        else if (isRecord(part.fileData) && typeof part.fileData.fileUri === 'string') data.push({ url: part.fileData.fileUri })
        else if (typeof part.text === 'string' && /^https?:\/\//iu.test(part.text.trim())) data.push({ url: part.text.trim() })
      }
    }
    const payload = { data }, providerMs = Math.round(performance.now() - started)
    const hasUrl = data.some(item => 'url' in item)
    if (hasUrl) await this.options.secrets.set(pendingKey, JSON.stringify({ owner, payload, providerMs }))
    const response = new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
    this.responseInfo.set(response, { providerMs, ...(hasUrl ? { pendingKey } : {}) })
    return response
  }

  private async mediaResponse(model: AiCloudMediaModel, input: ImageRequestOptions & { prompt: string; requestId: string; references?: ImageReference[]; mask?: ImageReference }, signal?: AbortSignal): Promise<Response> {
    const started = performance.now()
    const editing = (input.references?.length ?? 0) > 0
    const operation = model.imageProtocol === 'gemini' ? 'gemini_image' : editing ? 'image_edit' : 'image'
    const task = await (async () => {
      const parameters = model.imageProtocol === 'gemini'
        ? { ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}), ...(input.imageSize ? { image_size: input.imageSize } : {}) }
        : { ...(input.size === 'auto' && input.resolution ? {} : { size: input.size }), quality: input.quality, ...(input.resolution ? { resolution: input.resolution } : {}), ...(input.size === 'auto' && input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}) }
      const request: MediaRequest = { groupId: model.groupId, modelId: model.modelId, profileId: model.profileId, operation, requestId: input.requestId, prompt: input.prompt, parameters, ...(input.references ? { references: input.references } : {}), ...(input.mask ? { mask: input.mask } : {}), async: true }
      const submitted = await this.media.submit(request, signal)
      this.checkOwner(signal)
      return ['completed', 'succeeded'].includes(submitted.status) ? submitted : this.media.wait(submitted.requestId, 600_000, signal)
    })()
    if (!['completed', 'succeeded'].includes(task.status) || !task.artifacts.length) throw new Error('媒体任务未完成，请恢复原任务：' + task.requestId)
    const providerMs = Math.round(performance.now() - started)
    this.checkOwner(signal)
    const result = await this.media.download(task.requestId, task.artifacts[0]!.key, signal)
    const response = new Response(JSON.stringify({ data: [{ b64_json: Buffer.from(result.bytes).toString('base64'), revised_prompt: task.artifacts[0]?.revisedPrompt, quality: task.artifacts[0]?.quality }] }), { headers: { 'content-type': 'application/json' } })
    this.responseInfo.set(response, { providerMs, downloadMs: Math.round(performance.now() - started) - providerMs })
    return response
  }

  private async readImageModel(): Promise<ImageModelSelection | undefined> {
    try { return await this.options.imageModel?.() }
    catch { throw new Error('IMAGE_CONFIGURATION_UNAVAILABLE: 无法读取生图插件配置中的生图模型，请恢复配置服务后重试。') }
  }

  private async readImageQuality(): Promise<ImageGenerationQuality | undefined> {
    try { return await this.options.imageQuality?.() }
    catch { throw new Error('IMAGE_CONFIGURATION_UNAVAILABLE: 无法读取生图插件配置中的生图质量，请恢复配置服务后重试。') }
  }

  private resolveConfiguredQuality(explicit: ImageGenerationQuality | undefined, configured: ImageGenerationQuality | undefined): ImageGenerationQuality {
    const quality = explicit ?? configured ?? DEFAULT_IMAGE_QUALITY
    if (!isImageQuality(quality)) throw new Error('IMAGE_CONFIGURATION_INVALID: 生图插件配置中的生图质量无效，请重新选择。')
    return quality
  }

  private async resolveRequestOptions(model: AiCloudManagedModel, input: GenerateImageInput, selection: ImageModelSelection | undefined): Promise<ImageRequestOptions> {
    if (model.imageProtocol === 'gemini') {
      if (input.size !== undefined && input.size !== 'auto') throw new Error('IMAGE_PROTOCOL_PARAMETER_MISMATCH: Gemini 使用 image_size 档位和 aspect_ratio，不支持 OpenAI 像素 size；请保留所选分组并明确所需档位。')
      return { size: 'auto', quality: 'auto', ...this.resolveGeminiOptions(model, input, selection) }
    }
    // Older schemas exposed both protocols. A concrete pixel size is already
    // unambiguous: discard only the redundant Gemini tier, never translate it
    // or send it to the OpenAI endpoint. A tier alone still needs correction.
    if (input.imageSize !== undefined && !/^\d+\s*[x×]\s*\d+$/iu.test(input.size?.trim() ?? '')) throw new Error('IMAGE_PROTOCOL_PARAMETER_MISMATCH: 当前协议为 OpenAI。移除 image_size，传入对话中明确的像素 size（例如 3840x2160）；质量沿用当前环境。不要原样重试。')
    const configured = imageSelectionMatchesModel(selection, model) ? selection : undefined
    const resolution = input.size === undefined ? configured?.resolution?.trim() : undefined
    const pixelResolution = resolution && /^(?:auto|\d+x\d+)$/u.test(resolution) ? resolution : undefined
    if (input.requireSize && (input.size?.trim() === '' || (input.size === undefined && (!pixelResolution || pixelResolution === 'auto')))) {
      throw new Error('IMAGE_SIZE_REQUIRED: 请先从当前对话提取尺寸并传 size（例如 3840x2160）；确实未指定时询问用户。不能将缺失尺寸默认为 auto，也不能只传 aspect_ratio。模型和质量继续使用生图插件配置。')
    }
    const size = validateImageSize(input.size ?? pixelResolution)
    const aspectRatio = input.aspectRatio?.trim() || (input.size === undefined && !pixelResolution ? configured?.aspectRatio?.trim() : undefined)
    return { size, quality: this.resolveConfiguredQuality(input.quality, await this.readImageQuality()), ...(aspectRatio ? { aspectRatio } : {}), ...(resolution && !pixelResolution ? { resolution } : {}) }
  }

  private resolveGeminiOptions(model: AiCloudManagedModel, input: Pick<GenerateImageInput, 'size' | 'aspectRatio' | 'imageSize'>, selection: ImageModelSelection | undefined): { aspectRatio?: string; imageSize: string } {
    const configured = imageSelectionMatchesModel(selection, model) ? selection : undefined
    // Gemini uses an aspect-ratio enum. OpenAI's WIDTHxHEIGHT `size` must not
    // be translated implicitly because it can silently select the wrong route
    // capability or resolution tier.
    const ratio = input.aspectRatio?.trim() || configured?.aspectRatio?.trim()
    const supportedRatios = model.aspectRatios ?? []
    if (ratio && supportedRatios.length && !supportedRatios.includes(ratio)) throw new Error(`IMAGE_ASPECT_RATIO_UNSUPPORTED: ${model.modelId} supports ${supportedRatios.join(', ')}, not ${ratio}.`)
    const declaredSizes = model.imageSizes?.length ? model.imageSizes : model.resolutions ?? []
    const supportedSizes = [...new Set(declaredSizes.flatMap(value => {
      try { return [normalizeGeminiImageSize(value)] } catch { return [] }
    }))]
    // Older environment records used `resolution`; keep those records
    // meaningful when the selected route is Gemini.
    const legacyResolution = configured?.resolution?.trim()
    const configuredSize = configured?.imageSize?.trim() || (legacyResolution && /^(?:512|1K|1024|2K|2048|4K|4096)$/iu.test(legacyResolution) ? legacyResolution : undefined)
    const selectedSize = input.imageSize?.trim() || configuredSize
    const requestedSize = selectedSize || '4K'
    const normalized = normalizeGeminiImageSize(requestedSize)
    if (declaredSizes.length && !supportedSizes.includes(normalized)) throw new Error(`IMAGE_SIZE_UNSUPPORTED: ${model.modelId} does not declare ${normalized}; choose one of ${supportedSizes.length ? supportedSizes.join(', ') : 'its supported Gemini image sizes'} in Environment settings.`)
    return { ...(ratio ? { aspectRatio: ratio } : {}), imageSize: normalized }
  }

  private assertTrustedGateway(model: AiCloudManagedModel): URL {
    const url = new URL(model.baseUrl)
    if (url.protocol !== 'https:' || !['hkcode.aicodeme.xyz', 'code.aicodeme.xyz', 'code.aicodeme.cn'].includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash || !['/v1', '/v1/'].includes(url.pathname)) throw new Error('IMAGE_UNTRUSTED_GATEWAY')
    return url
  }

  private async finishResponse(
    response: Response,
    workspace: string,
    target: string,
    model: AiCloudManagedModel,
    requestedSize: ImageSize,
    quality: ImageGenerationQuality,
    overwrite: boolean,
    signal?: AbortSignal,
    protection?: { source: Uint8Array; mask: Uint8Array },
  ): Promise<GenerateImageResult> {
    if (!response.ok) {
      const action = response.status === 400 || response.status === 422 ? 'Correct the request parameters before retrying.' : response.status === 401 || response.status === 403 ? 'Refresh the account credentials.' : 'Keep successful assets and retry this request after checking the service.'
      // Expose only structured, allowlisted parameter hints, never a raw
      // provider message that might contain credentials or signed URLs.
      let hint = ''
      if (response.status === 400 || response.status === 422) {
        try {
          const body = await response.json() as unknown
          const error = isRecord(body) && isRecord(body.error) ? body.error : undefined
          const param = error?.param
          if (typeof param === 'string' && ['size', 'quality', 'aspect_ratio', 'image_size', 'imageSize', 'aspectRatio', 'resolution'].includes(param)) {
            const values = error?.allowed_values ?? error?.supported_values
            const supported = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && /^(?:auto|low|medium|high|xhigh|max|\d{1,5}x\d{1,5}|\d{1,2}:\d{1,2}|512|[124]K)$/u.test(value)).slice(0, 20) : []
            hint = ` parameter=${param}${supported.length ? `; supported=${supported.join(',')}` : ''}.`
          }
        } catch { /* Missing structured hints must not hide the HTTP error. */ }
      }
      throw new Error(`Image request failed (HTTP ${response.status}).${hint} ${action}`)
    }
    this.checkOwner(signal)
    const started = performance.now()
    const info = this.responseInfo.get(response)
    const decoded = await decodeImagePayload(await response.json() as unknown, this.options.fetch, signal, this.options.downloadTimeoutMs)
    const downloadMs = (info?.downloadMs ?? 0) + Math.round(performance.now() - started)
    const processingStarted = performance.now()
    const normalized = await normalizePng(decoded.bytes, signal)
    const protectedResult = protection ? await preserveMaskedPixels(protection.source, protection.mask, normalized) : undefined
    const png = protectedResult?.bytes ?? normalized
    const metadata = await sharp(png, { failOn: 'error' }).metadata()
    if (!Number.isInteger(metadata.width) || !Number.isInteger(metadata.height)) {
      throw new Error('Generated image has no readable dimensions.')
    }
    this.checkOwner(signal)
    await atomicWrite(workspace, target, png, overwrite)

    const base: GenerateImageResult = {
      path: target,
      model: model.modelId,
      providerId: model.providerId,
      groupId: model.groupId,
      bytes: png.byteLength,
      requestedSize,
      actualWidth: metadata.width,
      actualHeight: metadata.height,
      quality,
      requestedQuality: quality,
      ...(protectedResult ? { maskProtection: protectedResult.evidence } : {}),
      actualQuality: decoded.actualQuality ?? 'unreported',
      responseFormat: decoded.responseFormat,
      timings: { providerMs: info?.providerMs ?? 0, downloadMs, processingMs: Math.round(performance.now() - processingStarted), totalMs: (info?.resumed ? 0 : info?.providerMs ?? 0) + downloadMs + Math.round(performance.now() - processingStarted) },
      ...(info?.resumed ? { resumedDownload: true } : {}),
      ...(decoded.transport ? { downloadTransport: decoded.transport } : {}),
      ...(decoded.revisedPrompt === undefined ? {} : { revisedPrompt: decoded.revisedPrompt }),
    }
    const attachments = this.options.attachments?.()
    if (info?.pendingKey) await this.options.secrets.delete(info.pendingKey)
    this.checkOwner(signal)
    if (attachments === undefined) {
      return { ...base, previewWarning: 'Image preview is unavailable because no attachment service is mounted.' }
    }
    try {
      const ref = await attachments.saveImage({ data: png, mediaType: 'image/png', name: basename(target) })
      const attachment = attachmentValue(ref)
      return { ...base, image: attachment, attachment }
    } catch (error) {
      return { ...base, previewWarning: `Image was saved, but its conversation preview could not be stored: ${errorMessage(error)}` }
    }
  }
}

function nonEmptyPrompt(raw: string): string {
  const prompt = raw.trim()
  if (!prompt) throw new Error('prompt must be a non-empty string')
  return prompt
}

export function validateImageSize(raw: string | undefined): ImageSize {
  const value = raw?.trim().replace(/\s*[xX×]\s*/gu, 'x') || 'auto'
  if (value === 'auto') return value
  const match = /^(\d+)x(\d+)$/u.exec(value)
  if (match === null) throw new Error('size must be auto or a positive WIDTHxHEIGHT value, for example 2048x2048')
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('size must use positive integer dimensions, for example 2048x2048')
  }
  if (width % 16 !== 0 || height % 16 !== 0) {
    throw new Error('size width and height must be multiples of 16')
  }
  const ratio = width / height
  if (ratio < 1 / 3 || ratio > 3) {
    throw new Error('size aspect ratio must be between 1:3 and 3:1')
  }
  // OpenAI permits up to 3840x2160 for landscape and the transposed
  // dimensions for portrait. Keep both axes bounded while allowing square
  // and custom 16:9/9:16 requests.
  const landscape = width >= height
  const maxWidth = landscape ? 3840 : 2160
  const maxHeight = landscape ? 2160 : 3840
  if (width > maxWidth || height > maxHeight) {
    throw new Error(`size exceeds the supported maximum of ${maxWidth}x${maxHeight}`)
  }
  return value as ImageSize
}

function isImageQuality(value: unknown): value is ImageGenerationQuality {
  return value === 'auto' || value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function imageSelectionMatchesModel(selection: ImageModelSelection | undefined, model: AiCloudManagedModel): boolean {
  return selection !== undefined
    && selection.providerId === model.providerId
    && selection.groupId === model.groupId
    && selection.modelId === model.modelId
    && (!selection.profileId || !('profileId' in model) || selection.profileId === model.profileId)
}

async function workspaceRoot(cwd: string): Promise<string> {
  if (!isAbsolute(cwd)) throw new Error('The session working directory must be absolute.')
  const root = await realpath(cwd)
  if (!(await stat(root)).isDirectory()) throw new Error('The session working directory must be a directory.')
  return root
}

function rejectParentTraversal(raw: string, label: string): void {
  if (raw.split(/[\\/]+/u).includes('..')) throw new Error(`${label} must not contain '..' path segments`)
}

function assertInside(root: string, target: string, label: string): void {
  const rel = relative(root, target)
  if (rel === '..' || rel.startsWith(`..\\`) || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`${label} must stay inside the current session working directory`)
  }
}

async function safeOutputPath(root: string, raw: string, overwrite: boolean, expectedExtension = '.png'): Promise<string> {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('output_path must be a non-empty PNG path')
  rejectParentTraversal(trimmed, 'output_path')
  const target = resolve(root, trimmed)
  assertInside(root, target, 'output_path')
  if (extname(target).toLowerCase() !== expectedExtension) throw new Error(`output_path must use the ${expectedExtension} extension`)
  await assertExistingAncestorInside(root, dirname(target), 'output_path')
  try {
    const info = await lstat(target)
    const resolved = await realpath(target)
    assertInside(root, resolved, 'output_path')
    if (!info.isFile() && !info.isSymbolicLink()) throw new Error('output_path must name a file')
    if (!overwrite) throw new Error('output_path already exists; set overwrite=true to replace it')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  return target
}

async function assertExistingAncestorInside(root: string, start: string, label: string): Promise<void> {
  let current = start
  for (;;) {
    try {
      const resolved = await realpath(current)
      assertInside(root, resolved, label)
      return
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      const parent = dirname(current)
      if (parent === current) throw error
      current = parent
    }
  }
}

async function inspectInputImage(root: string, raw: string, label: string, signal?: AbortSignal): Promise<InspectedImage> {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error(`${label} must be a non-empty image path`)
  rejectParentTraversal(trimmed, label)
  const declared = IMAGE_MEDIA_TYPES[extname(trimmed).toLowerCase()]
  if (declared === undefined) throw new Error(`${label} must use PNG, JPEG, or WebP`)
  const requested = resolve(root, trimmed)
  assertInside(root, requested, label)
  const path = await realpath(requested)
  assertInside(root, path, label)
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`${label} must name a regular file`)
  if (info.size > MAX_INPUT_IMAGE_BYTES) throw new Error(`${label} exceeds the 50 MiB limit`)
  signal?.throwIfAborted()
  const data = new Uint8Array(await readFile(path, signal === undefined ? undefined : { signal }))
  signal?.throwIfAborted()
  let metadata: { format?: string; width?: number; height?: number; hasAlpha?: boolean }
  try {
    const image = sharp(data, { failOn: 'error', limitInputPixels: false })
    metadata = await image.metadata()
    await image.raw().toBuffer()
  } catch (error) {
    throw new Error(`${label} is not a valid PNG, JPEG, or WebP image`, { cause: error })
  }
  const mediaType = SHARP_MEDIA_TYPES[metadata.format ?? '']
  if (mediaType === undefined || metadata.width === undefined || metadata.height === undefined) {
    throw new Error(`${label} is not a supported PNG, JPEG, or WebP image`)
  }
  if (mediaType !== declared) throw new Error(`${label} extension does not match the actual image format`)
  return { path, data, mediaType, width: metadata.width, height: metadata.height, hasAlpha: metadata.hasAlpha === true }
}

function validateMask(mask: InspectedImage, primary: InspectedImage): void {
  if (mask.mediaType !== primary.mediaType) throw new Error('mask_path must use the same image format as input_paths[0]')
  if (mask.width !== primary.width || mask.height !== primary.height) {
    throw new Error('mask_path must have the same dimensions as input_paths[0]')
  }
  if (!mask.hasAlpha) throw new Error('mask_path must contain an alpha channel')
}

function sameImagePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function trustedBaseUrl(raw: string): string {
  const url = new URL(raw)
  const trustedHost = ['hkcode.aicodeme.xyz', 'code.aicodeme.xyz', 'code.aicodeme.cn'].includes(url.hostname)
  if (url.protocol !== 'https:' || !trustedHost || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/v1') {
    throw new Error('The configured image model endpoint is not a trusted ZeroWall AI Cloud URL.')
  }
  return url.toString().replace(/\/$/u, '')
}

async function decodeImagePayload(
  payload: unknown,
  fetcher?: typeof fetch,
  signal?: AbortSignal,
  downloadTimeoutMs = 600_000,
): Promise<{ bytes: Uint8Array; responseFormat: 'url' | 'b64_json'; transport?: 'single' | 'range'; revisedPrompt?: string; actualQuality?: ImageGenerationQuality }> {
  if (!isRecord(payload) || !Array.isArray(payload.data) || !isRecord(payload.data[0])) throw new Error('Image request returned no image.')
  const item = payload.data[0]
  const revisedPrompt = typeof item.revised_prompt === 'string' && item.revised_prompt.trim() ? item.revised_prompt : undefined
  const actualQuality = isImageQuality(item.quality) ? item.quality : isImageQuality(item.actual_quality) ? item.actual_quality : undefined
  if (typeof item.b64_json === 'string' && item.b64_json.length > 0) {
    if (item.b64_json.length > MAX_OUTPUT_IMAGE_BYTES * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(item.b64_json)) throw new Error('Image request returned invalid or oversized base64.')
    return { bytes: Buffer.from(item.b64_json, 'base64'), responseFormat: 'b64_json', ...(revisedPrompt === undefined ? {} : { revisedPrompt }), ...(actualQuality === undefined ? {} : { actualQuality }) }
  }
  if (typeof item.url === 'string') {
    const url = new URL(item.url)
    const downloaded = await downloadImageBytes(url, { ...(signal ? { signal } : {}), timeoutMs: downloadTimeoutMs,
      ...(fetcher ? { fetch: (url, signal, headers) => fetcher(url, { signal, ...(headers ? { headers } : {}), redirect: 'error' }) } : {}) })
    return { bytes: downloaded.bytes, transport: downloaded.transport, responseFormat: 'url', ...(revisedPrompt === undefined ? {} : { revisedPrompt }), ...(actualQuality === undefined ? {} : { actualQuality }) }
  }
  throw new Error('Image request returned neither image bytes nor a download URL.')
}

export async function preserveMaskedPixels(source: Uint8Array, mask: Uint8Array, generated: Uint8Array): Promise<{ bytes: Buffer; evidence: NonNullable<GenerateImageResult['maskProtection']> }> {
  const decode = (bytes: Uint8Array) => sharp(bytes, { failOn: 'error' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const [original, alphaMask, candidate] = await Promise.all([decode(source), decode(mask), decode(generated)])
  const { width, height } = original.info
  if ([alphaMask, candidate].some(image => image.info.width !== width || image.info.height !== height)) throw new Error('IMAGE_MASK_SIZE_MISMATCH: provider output differs from the protected source; no output was applied.')
  const data = Buffer.from(original.data)
  let protectedPixels = 0, editablePixels = 0
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4, keep = alphaMask.data[offset + 3]!
    if (keep === 255) { protectedPixels++; continue }
    editablePixels++
    for (let channel = 0; channel < 4; channel++) data[offset + channel] = Math.round((original.data[offset + channel]! * keep + candidate.data[offset + channel]! * (255 - keep)) / 255)
  }
  const bytes = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
  if (bytes.byteLength > MAX_OUTPUT_IMAGE_BYTES) throw new Error('Protected image exceeds the 64 MiB safety limit.')
  return { bytes, evidence: { sourceSha256: createHash('sha256').update(source).digest('hex'), maskSha256: createHash('sha256').update(mask).digest('hex'), protectedPixels, editablePixels } }
}

async function normalizePng(data: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  let png: Buffer
  try {
    png = await sharp(data, { failOn: 'error', limitInputPixels: false }).png().toBuffer()
  } catch (error) {
    throw new Error('Image request returned invalid raster bytes.', { cause: error })
  }
  signal?.throwIfAborted()
  if (png.byteLength > MAX_OUTPUT_IMAGE_BYTES) throw new Error('Generated image exceeds the 64 MiB safety limit.')
  return png
}

async function atomicWrite(root: string, target: string, data: Uint8Array, overwrite: boolean): Promise<void> {
  const parent = dirname(target)
  await mkdir(parent, { recursive: true })
  assertInside(root, await realpath(parent), 'output_path')
  const temporary = resolve(parent, `.${basename(target)}.${randomUUID()}.tmp`)
  await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
  try {
    if (overwrite) {
      await rename(temporary, target)
    } else {
      await link(temporary, target)
      await unlink(temporary)
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    if (!overwrite && error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new Error('output_path already exists; set overwrite=true to replace it', { cause: error })
    }
    throw error
  }
}

function attachmentValue(ref: ImageAttachmentRef): ImageAttachmentValue {
  return {
    attachmentId: String(ref.attachmentId),
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name === undefined ? {} : { name: ref.name }),
  }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
    || error instanceof Error && error.name === 'AbortError'
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

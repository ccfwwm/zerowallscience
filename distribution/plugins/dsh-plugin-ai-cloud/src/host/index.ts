import type { Context } from '@deepseek-ai/cordis'
import * as account from '../account/host/index.js'
import * as cloud from '../cloud/host/index.js'
import type { Config as AiCloudConfig } from '../cloud/host/index.js'
import { ZeroWallImages } from '../cloud/host/images.js'
export const name = 'zerowall-ai-cloud'
export const inject = ['credentials', 'llm']
export { Config } from '../cloud/host/index.js'
/** Compose account, inference, and image services.
 * @param ctx - The plugin context.
 * @param config - Validated AI Cloud settings.
 */
export function apply(ctx: Context, config: AiCloudConfig): void {
  ctx.plugin(account)
  ctx.plugin(cloud, config)
  ctx.plugin(ZeroWallImages)
}
export { AiCloudClient, ZeroWallAccountService } from '../account/host/index.js'
export type { AccountSecretStore } from '../account/host/index.js'
export { ZeroWallImages } from '../cloud/host/images.js'
export { AiCloudMediaService, downloadImageBytes, normalizeGeminiImageSize, mediaTarget, publicReferenceURL, normalizeMediaReferences } from '../cloud/host/index.js'
export { resolveImageProtocol, uniqueMediaModels } from '../account/shared/types.js'
export type { ZeroWallMedia, MediaRequest, MediaTask, MediaSelection, ZeroWallMediaJobs } from '../cloud/shared/media.js'

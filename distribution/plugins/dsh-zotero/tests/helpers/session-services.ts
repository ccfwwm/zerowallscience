/** Session providers required before mounting SystemPrompt in a plugin test. */
import type { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

/**
 * Mount the same Session providers as the desktop profile.
 * @param ctx - Test context that owns the providers.
 */
export async function mountSessionServices(ctx: Context): Promise<void> {
  await ctx.plugin(PersistedSessionDataService).await()
  await ctx.plugin(SessionProjectionRegistry).await()
}

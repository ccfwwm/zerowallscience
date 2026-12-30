/** Connect the built-in market to the installed Skills manager without another plugin package. */
import type { Context } from '@deepseek-ai/cordis'
import type { MarketSkillInstaller } from '@deepseek-ai/dsh-plugin-market'

/**
 * Register the host-only verified importer. Older managers have no safe selective install method.
 * @param ctx - Running Desktop application.
 */
export function installMarketSkills(ctx: Context): void {
  ctx.inject(['pluginMarket', 'zerowallSkills'], (scope) => {
    const skills = scope.get('zerowallSkills') as { market?: MarketSkillInstaller }
    const installer = skills.market
    if (!installer) {
      scope.logger.warn('Update Skills management to enable verified skill updates.')
      return
    }
    scope.effect(() => {
      const dispose = scope.pluginMarket.registerSkillInstaller(installer)
      return async () => { await dispose?.() }
    })
  })
}

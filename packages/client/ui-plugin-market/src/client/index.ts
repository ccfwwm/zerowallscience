/**
 * Discover, browser half: the Plugins page tab that browses the plugin market indexes the user configures through the
 * `pluginMarket` Remote and installs an entry through the page's install dialog; entry pages show each version's
 * detail document.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the ctx.remote Context merge, the forwarded events, and the `plugins.tab` slot declaration.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-plugin-manager/types'
import type {} from '@deepseek-ai/dsh-plugin-market/types'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { DiscoverSection } from './DiscoverSection.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { UpdateStatus } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSkillCatalogController, pendingSkillReleases } from './skill-catalog-store.ts'
import { SkillCatalogTab, SkillCatalogUpdates, SkillCatalogFeedback, type SkillCatalogFace } from './SkillCatalog.tsx'
import { skillDe, skillEn, skillEs, skillFr, skillJa, skillPt, skillRu, skillZh } from './skill-locales.ts'
import { en, ja, es, fr, de, ru, pt, zh, type PluginMarketLocaleKey } from './locales.ts'
import { DiscoverController } from './market-store.ts'

export type { DiscoverFace, DiscoverState } from './market-store.ts'
export type { PluginMarketLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Discover tab copy. */
    'pluginMarket': PluginMarketLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'pluginMarket'

/** Services the section reads. */
export const inject = ['slots', 'locale', 'remote', 'remote:pluginMarket', 'remote:pluginRegistryProbe']

/**
 * Contribute Discover to the Plugins page and keep it current on Host changes.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-plugin-market: dictionaries')
  const controller = new DiscoverController(ctx, () => document.baseURI)
  ctx.effect(() => () => { controller.dispose() }, 'ui-plugin-market: controller')
  ctx.effect(() => {
    const disposers = [
      ctx.remote.$on('plugin-market/changed', () => { controller.sourcesChanged() }),
      ctx.remote.$on('plugin-manager/changed', () => { controller.bundlesChanged() }),
      ctx.on('connection/reset', () => {
        controller.sourcesChanged()
        controller.detailsReset()
      }),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-plugin-market: host invalidations')
  const face = controller.face(text => ctx.locale.resolveText(text))
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab', id: 'discover', label: () => t('title'), locale: NS, inject: () => face,
  }, DiscoverSection))
  ctx.effect(() => ctx.locale.register('pluginMarket.skills', { en: skillEn, zh: skillZh, ja: skillJa, es: skillEs, fr: skillFr, de: skillDe, ru: skillRu, pt: skillPt }))
  const skills = createSkillCatalogController({
    read: async (refresh) => {
      const result = await ctx.remote.pluginMarket.readSkills(refresh)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    change: async (change) => {
      const result = await ctx.remote.pluginMarket.changeSkills(change)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
  })
  ctx.effect(() => skills.dispose)
  const skillFace = (): SkillCatalogFace => ({
    ...skills, hooks: { skills: skills.store }, resolveText: text => ctx.locale.resolveText({ ...text, en: text.en ?? '' }),
  })
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab', id: 'skills', order: 20, label: () => ctx.locale.bind('pluginMarket.skills')('title'),
    locale: 'pluginMarket.skills', inject: skillFace,
  }, SkillCatalogTab))
  ctx.slots.inject('settings.updates.plugins', () => ctx.slots.register({
    name: 'settings.updates.plugins', id: 'market-skills', order: 20, locale: 'pluginMarket.skills', inject: skillFace,
  }, SkillCatalogUpdates))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'market-skills-feedback', locale: 'pluginMarket.skills', inject: skillFace,
  }, SkillCatalogFeedback))
  ctx.inject(['updateCenter'], (scope) => {
    const status = createSnapshotStore<UpdateStatus>({ available: 0, revision: '', ready: false, busy: false, failed: false, checked: false })
    const publish = (): void => {
      const state = skills.store.getSnapshot()
      const releases = pendingSkillReleases(state.catalog)
      const { resolveText } = skillFace()
      const error = state.catalog.error
      const items = releases.map(row => ({
        id: row.id, title: resolveText(row.title), currentVersion: row.installedVersion, targetVersion: row.version,
        releaseNotes: resolveText(row.notes ?? row.description), publishedAt: row.publishedAt,
        source: new URL(row.url).hostname,
      }))
      status.set({ available: releases.length, items,
        problem: error === undefined ? undefined : ctx.locale.bind('pluginMarket.skills')(error.code === 'partial' ? 'partial' : 'failed') + ' · ' + error.code, revision: releases.map(row => `${row.id}@${row.version}`).sort().join(','),
        ready: false, busy: state.busy, failed: state.catalog.error !== undefined, checked: state.checked })
    }
    publish()
    scope.effect(() => skills.store.subscribe(publish))
    scope.effect(() => ctx.locale.subscribe(publish))
    scope.effect(() => scope.updateCenter.register('skills', { status, check: () => skills.read(true), prepare: skills.update }))
    scope.effect(() => {
      const refresh = () => { void skills.read(true) }
      refresh()
      const timer = setInterval(refresh, 86_400_000)
      return () => { clearInterval(timer) }
    })
  })

}

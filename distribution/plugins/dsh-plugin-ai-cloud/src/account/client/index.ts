import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { ProjectMenu } from './ProjectMenu.js'
import { ProjectTab, projectCards, type ProjectSource } from './ProjectTab.js'
import { createElement } from 'react'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { AiCloudGateway, AiCloudGatewayProbe, AiCloudAccountSnapshot, AiCloudSavedLogin } from '../shared/types.js'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { GroupCatalogStore } from './group-catalog.js'
import { GroupedModelSelect } from './GroupedModelSelect.js'
import { MODEL_NS, zh, en } from './model-locales.js'
import { AccountSurface, AccountSection, AccountReady } from './account-surface.js'
import { AiCloudAccountButton, type Actions } from './AiCloudAccountButton.tsx'
import { ManagedProviderCard } from './ManagedProviderCard.js'
import { CLOUD_ACCOUNT_DOCS_URL, ZeroWallDocsFooterAction } from './CloudDocsCard.js'
import { ZeroWallHomeFrame, ZeroWallStarters } from './HomeFrame.js'
import { NS, unwrapRemoteResult } from '../../base-client-helpers.js'
import { zh as accountZh, en as accountEn } from './locales.js'

type AccountRemote = import('@deepseek-ai/dsh-typert-protocol').TypertClientRemote['zerowallAccount']

export const inject = ['slots', 'locale', 'remote', 'connection', 'sidebarRight', 'remote:zerowallAccount', 'remote:models']
type DocsSidebar = { openTab: (kind: string, options?: { params?: { url: string } }) => void }

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh: accountZh, en: accountEn }), 'account: dictionaries')
  ctx.effect(() => ctx.locale.register(MODEL_NS, { zh, en }), 'account: model dictionaries')
  const t = ctx.locale.bind(NS)
  const openDocs = () => {
    if (ctx.get('sidebarRightTabs')?.get('browser')) {
      (ctx.get('sidebarRight') as DocsSidebar).openTab('browser', { params: { url: CLOUD_ACCOUNT_DOCS_URL } })
    } else window.open(CLOUD_ACCOUNT_DOCS_URL, '_blank', 'noopener,noreferrer')
  }
  const modelText = ctx.locale.bind(MODEL_NS)
  const surface = new AccountSurface()
  ctx.effect(() => () => surface.dispose())
  const openSettings = () => { ctx.emit('settings/open-section', 'zerowall-account') }
  const catalog = new GroupCatalogStore()
  ctx.effect(() => () => catalog.dispose())
  // Resolve dotted remotes through the reflection API while this plugin fiber
  // owns the declared dependency. Reading the proxy property directly can
  // escape the fiber during model-sync callbacks and throw Cordis's
  // `without inject` error.
  const accountRemote = ctx.get('remote:zerowallAccount') as AccountRemote | undefined
  const requireAccountRemote = () => {
    if (accountRemote === undefined) throw new Error('AI 云账户服务尚未连接，请稍后重试。')
    return accountRemote
  }
  type Launch = { url: string; proof: string; expiresAt?: number }
  let resetBrowser: (() => void) | undefined
  let browserRevision = 0
  ctx.inject(['desktopBrowserLogin', 'sidebarRightTabs'], scope => {
    const browser = scope.get('desktopBrowserLogin') as {
      open: (url: string, proof: string, source?: ProjectSource['actions'], renewal?: { expiresAt: number; issue: () => Promise<Launch> }) => void
      registerRestore?: (url: string, kind: string) => () => void
      reset: () => void
    }
    let disposed = false
    resetBrowser = () => { ++browserRevision; browser.reset() }
    scope.effect(() => () => { disposed = true; browser.reset(); resetBrowser = undefined })
    const openProject = async (project: string, source?: ProjectSource) => {
      const revision = surface.identityRevision
      try {
        const owner = browserRevision
        const issue = async () => {
          if (disposed || owner !== browserRevision) throw new Error('ACCOUNT_STATE_CHANGED')
          const next = unwrapRemoteResult<Launch>('zerowall.account.projectLogin', await requireAccountRemote().projectLogin(project))
          if (disposed || owner !== browserRevision) throw new Error('ACCOUNT_STATE_CHANGED')
          return next
        }
        const launch = await issue()
        if (disposed || source?.signal.aborted) return
        if (revision !== surface.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
        if (launch.expiresAt) browser.open(launch.url, launch.proof, source?.actions, { expiresAt: launch.expiresAt, issue })
        else browser.open(launch.url, launch.proof, source?.actions)
      } catch {
        if (disposed || source?.signal.aborted) return
        if (revision === surface.identityRevision && (!source || active?.status !== 'signedIn')) openSettings()
        if (source) throw new Error('PROJECT_UNAVAILABLE')
      }
    }
    const registerRestore = browser.registerRestore
    for (const card of projectCards) {
      const id = 'zerowall-' + card.application
      const title = () => t(card.title)
      if (registerRestore) scope.effect(() => registerRestore(card.home, id))
      scope.effect(() => scope.sidebarRightTabs.register({
        id, kind: id, title,
        guide: [{ id, order: card.order, title, description: () => t(card.description), icon: card.icon }],
      }))
      scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab', key: id, locale: NS,
        inject: () => ({ application: card.application, openProject, openSettings }),
      }, ProjectTab))
    }
    scope.slots.inject('sidebar.panellist.actions', () => scope.slots.register({
      name: 'sidebar.panellist.actions', id: 'zerowall-projects', locale: NS,
      inject: () => ({ openProject }),
    }, ProjectMenu))
  })
  const modelsRemote = ctx.get('remote:models')
  let active: AiCloudAccountSnapshot | undefined
  let discovery: Promise<AiCloudAccountSnapshot> | undefined
  let started = false
  const reset = (releaseBrowser = true) => {
    if (releaseBrowser) resetBrowser?.()
    ++surface.identityRevision
    discovery = undefined
    started = false
    surface.update('syncing', false)
    surface.update('syncError', undefined)
    surface.update('selection', undefined)
    surface.update('explicit', false)
  }
  const publish = (result: AiCloudAccountSnapshot) => {
    if (active?.email !== result.email || active?.gatewayBaseUrl !== result.gatewayBaseUrl) {
      surface.update('orders', [])
      surface.update('checkout', undefined)
      surface.update('activeOrder', undefined)
    }
    active = result
    catalog.update(result)
    surface.update('account', result)
    return result
  }
  const refreshModelCatalog = async (revision = surface.identityRevision) => {
    if (!modelsRemote) return
    const { default: selection } = unwrapRemoteResult<{ default: { provider: string; model: string } }>('models.catalog', await modelsRemote.catalog())
    if (revision === surface.identityRevision) surface.update('selection', selection)
  }
  const accountResult = async (operation: () => Promise<RemoteResult<AiCloudAccountSnapshot>>, changesIdentity = false) => {
    if (changesIdentity) reset()
    const revision = surface.identityRevision
    const result = unwrapRemoteResult('zerowall.account', await operation())
    if (revision !== surface.identityRevision) throw new Error('ACCOUNT_STATE_CHANGED')
    if (active?.status === 'signedIn' && !result.autoLoginRetryable &&
        (result.status !== 'signedIn' || result.email !== active.email || result.gatewayBaseUrl !== active.gatewayBaseUrl)) reset()
    return publish(result)
  }
  const sync = () => {
    if (discovery) return discovery
    const revision = surface.identityRevision
    surface.update('syncing', true)
    surface.update('syncError', undefined)
    discovery = (async () => {
      try {
        const result = unwrapRemoteResult('zerowall.account.discoverModels', await requireAccountRemote().discoverModels())
        if (revision !== surface.identityRevision || !active || active.email !== result.email || active?.gatewayBaseUrl !== result.gatewayBaseUrl) throw new Error('ACCOUNT_STATE_CHANGED')
        publish({ ...result, balance: active.balance, currency: active.currency, balanceFreshness: active.balanceFreshness, lowBalance: active.lowBalance })
        await refreshModelCatalog(revision)
        if (revision !== surface.identityRevision || !active) throw new Error('ACCOUNT_STATE_CHANGED')
        return active
      } catch (error) {
        if (revision === surface.identityRevision) surface.update('syncError', error instanceof Error ? error.message : t('account.syncFailed'))
        throw error
      } finally {
        if (revision === surface.identityRevision) { discovery = undefined; surface.update('syncing', false) }
      }
    })()
    return discovery
  }
  const current = async (useCache = false) => {
    const result = await accountResult(async () => {
      const remote = requireAccountRemote()
      if (useCache) {
        const stored = await remote.cached()
        if (stored.ok && stored.value.status === 'signedIn') return stored
      }
      return remote.current()
    })
    if (result.status === 'signedIn' && !started) start(result)
    return result
  }
  function start(result: AiCloudAccountSnapshot, discovered = false) {
    if (result.status !== 'signedIn') return result
    started = true
    const revision = surface.identityRevision
    void requireAccountRemote().hasSavedDefault().then(value => {
      if (revision === surface.identityRevision && value.ok) surface.update('explicit', value.value)
    })
    if (discovered) void refreshModelCatalog().catch(() => { if (revision === surface.identityRevision) surface.update('syncError', t('account.syncFailed')) })
    return result
  }
  const authenticated = async (op: () => Promise<RemoteResult<AiCloudAccountSnapshot>>) => {
    const result = start(await accountResult(op, true))
    // Login is an explicit remote action. Refresh the catalog once after it,
    // while ordinary startup and account reads remain cache-only.
    void sync().catch(() => { /* The cached authenticated state remains usable. */ })
    return result
  }
  const nodes = {
    list: async () => unwrapRemoteResult<AiCloudGateway[]>('zerowall.account.gateways', await requireAccountRemote().gateways()),
    probe: async () => unwrapRemoteResult<AiCloudGatewayProbe[]>('zerowall.account.probeGateways', await requireAccountRemote().probeGateways()),
    switch: async (url: string, model?: string, provider?: string) => {
      const next = await accountResult(() => requireAccountRemote().selectGateway(url, model, provider), true)
      return start(next, true)
    },
  }
  const bootstrap = async () => {
    const revision = surface.identityRevision
    const cached = await requireAccountRemote().cached()
    if (revision === surface.identityRevision && !active && cached.ok && cached.value.status === 'signedIn') publish(cached.value)
  }
  if (accountRemote) void bootstrap().catch(() => { /* The live check remains authoritative. */ })
  ctx.on('connection/reset', () => {
    reset(active?.status !== 'signedIn')
    catalog.clear()
    const revision = surface.identityRevision
    void current(true).catch(() => {
      if (revision === surface.identityRevision) surface.update('syncError', t('account.networkError'))
    })
  })
  ctx.effect(() => () => { ++surface.identityRevision })
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding', id: 'zerowall-account', order: 100, inject: () => ({ surface }),
  }, AccountReady))
  ctx.inject(['sessions'], scope => {
    const sessions = scope.sessions.list
    const restored = () => {
      if (surface.getSnapshot().startupReady) return
      const state = sessions.getSnapshot()
      if (state.phase === 'ready' && Object.values(state.byId).some(session => (session.retainedBy.mainView ?? 0) > 0 && !session.blank)) {
        surface.update('startupReady', true)
      }
    }
    restored()
    scope.effect(() => sessions.subscribe(restored))
  })
  ctx.inject(['modelDirectories', 'sessions', 'conversation'], scope => {
    const models = scope.modelDirectories
    const sessions = scope.sessions
    const blocks = scope.conversation.blocks
    const guarded = new WeakSet<object>()
    scope.slots.inject('conversation.input.model', () => scope.slots.register({
      name: 'conversation.input.model', priority: -20, locale: MODEL_NS,
      inject: (sessionId: any) => {
        const directory = models.directoryFor(sessionId)
        const available = sessions.subagentAddress(sessionId) === undefined
        const binding = sessions.binding(sessionId)
        const owner = sessions.scope(sessionId)
        if (available && binding && owner && !guarded.has(binding)) {
          guarded.add(binding)
          owner.effect(() => {
            const projection = binding.session.projections.faceOf('modelSelection')
            const blockStore = blocks.storeFor(sessionId)
            let own: { reason: string } | undefined
            const clear = () => {
              if (own && blockStore.getSnapshot() === own) blocks.set(sessionId, undefined)
              own = undefined
            }
            const check = () => {
              const state = surface.getSnapshot()
              const selection = directory.store.getSnapshot().current
              const projected = projection.getSnapshot()
              const factory = !selection || (selection.provider === 'deepseek-official' && selection.model === 'deepseek-flash')
                || (selection.provider === 'deepseek' && selection.model === 'deepseek-chat')
              if (!factory || !binding.session.getSnapshot().blank || state.explicit || state.account?.status !== 'signedIn'
                || (projected && typeof projected === 'object' && 'next' in projected && projected.next)) { clear(); return }
              if (blockStore.getSnapshot() !== own) return
              const reason = state.syncing ? t('account.waitModel') : state.syncError ?? t('account.missingModel')
              if (own?.reason === reason) return
              own = { reason }
              blocks.set(sessionId, own)
            }
            const off = [surface.subscribe(check), directory.store.subscribe(check), projection.subscribe(check), binding.session.subscribe(check)]
            check()
            return () => { for (const dispose of off) dispose(); clear(); guarded.delete(binding) }
          })
        }
        return { catalog, nodes, available, directory: directory.store, t: modelText, resolveText: (text: Parameters<typeof scope.locale.resolveText>[0]) => scope.locale.resolveText(text),
          load: () => { if (available) void directory.load().catch(() => {}) },
          select: (selection: any) => available ? directory.select(selection) : Promise.resolve(undefined),
        }
      },
    }, GroupedModelSelect))
  })
  ctx.slots.inject('settings.models.header', () => ctx.slots.register({
    name: 'settings.models.header', id: 'zerowall-ai-cloud', order: -20, locale: NS,
    inject: () => ({
      surface, sync,
      choose: async (group: string, provider: string, model: string) => {
        const revision = surface.identityRevision
        unwrapRemoteResult('zerowall.account.setDefaultModel', await requireAccountRemote().setDefaultModel(group, provider, model))
        await refreshModelCatalog(revision)
      },
    }),
  }, ManagedProviderCard))
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'zerowall-ai-cloud', order: -20, locale: NS,
    inject: (): Omit<Actions, 'useSurface' | 'useCatalog'> & { hooks: { surface: AccountSurface; catalog: GroupCatalogStore } } => ({
      surface, openSettings, automaticPrompt: true, managed: true, hooks: { surface, catalog },
      getAccount: () => current(!started),
      catalog,
      modelText,
      forgetLogin: async () => { unwrapRemoteResult('zerowall.account.forgetLogin', await requireAccountRemote().forgetLogin()) },
      savedLogin: async () => unwrapRemoteResult<AiCloudSavedLogin | undefined>('zerowall.account.savedLogin', await requireAccountRemote().savedLogin()),
      relogin: () => authenticated(() => requireAccountRemote().relogin()),
      getPublicConfig: async (gatewayBaseUrl?: string) => unwrapRemoteResult('zerowall.account.publicConfig', await requireAccountRemote().publicConfig(gatewayBaseUrl)),
      gateways: async () => unwrapRemoteResult('zerowall.account.gateways', await requireAccountRemote().gateways()),
      selectGateway: nodes.switch,
      login: (email: string, password: string, rememberPassword: boolean) => authenticated(() => requireAccountRemote().login({ email, password, rememberPassword })),
      register: (email: string, password: string, verificationCode: string, rememberPassword: boolean, gatewayBaseUrl?: string) => authenticated(() => requireAccountRemote().register({ email, password, verificationCode, rememberPassword, ...(gatewayBaseUrl === undefined ? {} : { gatewayBaseUrl }) })),
      sendCode: async (email: string, gatewayBaseUrl?: string) => unwrapRemoteResult('zerowall.account.sendCode', await requireAccountRemote().sendCode({ email, ...(gatewayBaseUrl === undefined ? {} : { gatewayBaseUrl }) })),
      forgotPassword: async (email: string, gatewayBaseUrl?: string) => { unwrapRemoteResult('zerowall.account.forgotPassword', await requireAccountRemote().forgotPassword({ email, ...(gatewayBaseUrl === undefined ? {} : { gatewayBaseUrl }) })) },
      logout: async () => {
        reset()
        unwrapRemoteResult('zerowall.account.logout', await requireAccountRemote().logout())
        publish({ status: 'signedOut', models: [], lowBalance: false, balanceFreshness: 'stale' })
      },
      discoverModels: sync,
      checkoutInfo: async () => unwrapRemoteResult('zerowall.account.checkoutInfo', await requireAccountRemote().checkoutInfo()),
      computeSettings: async (input) => unwrapRemoteResult('zerowall.account.computeSettings', await requireAccountRemote().computeSettings(input)),
      listOrders: async () => unwrapRemoteResult('zerowall.account.listOrders', await requireAccountRemote().listOrders()),
      createOrder: async (amount: number, paymentType: string) => unwrapRemoteResult('zerowall.account.createOrder', await requireAccountRemote().createOrder({ amount, paymentType })),
      getOrder: async (orderId: number) => unwrapRemoteResult('zerowall.account.getOrder', await requireAccountRemote().getOrder({ orderId })),
      verifyOrder: async (outTradeNo: string) => unwrapRemoteResult('zerowall.account.verifyOrder', await requireAccountRemote().verifyOrder({ outTradeNo })),
    }),
  }, AiCloudAccountButton))
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'zerowall-docs', order: -10, locale: NS,
    inject: () => ({ openDocs }),
  }, ZeroWallDocsFooterAction))
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({ name: 'conversation.hero.frame', id: 'zerowall-home-frame', locale: NS, inject: () => ({ t, openDocs }) }, ZeroWallHomeFrame))
  ctx.slots.inject('conversation.hero.starters', () => ctx.slots.register({
    name: 'conversation.hero.starters', priority: -20, locale: NS, inject: () => ({ openDocs }),
  }, ZeroWallStarters))
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'zerowall-account', order: 20, locale: NS, label: () => t('account.settingsNav'), inject: () => ({ surface }) }, AccountSection))
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: '@zerowall/dsh-plugin-ai-cloud',
  }, ({ view }: PluginConfigViewProps) => view === 'page' ? createElement(AccountSection, { surface }) : null))
}

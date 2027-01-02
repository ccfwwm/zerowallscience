import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createElement } from 'react'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '../../lib/typert.remote-client.js'
import type { RemoteResult, TypertRemoteNamespace } from '@deepseek-ai/dsh-typert-protocol'
import type { ClaudeCodeSettingsApi, ClaudeGlobalSettingsView, ClaudeNativeSettings } from '../shared/types.js'
import { ClaudeCodeSettingsSection } from './ClaudeCodeSettingsSection.js'
import { ClaudeTranscriptNode, claudeTranscriptDefinition } from './ClaudeTranscript.js'
import { applyClaudeMarkdownTheme } from './upstream/markdown-theme.js'
import { CLAUDE_NS, en, zh } from './locales.js'
import { ClaudePermissionSelect } from './ClaudePermissionSelect.js'
import type { ClaudePermissionView } from '../shared/types.js'
import { AssistantSettings, type AssistantSettingsActions } from './AssistantSettings.js'
import { assistantDefaults } from './assistant-defaults.js'
import { registerAssistantModels } from './assistant-models.js'
import type { AssistantEngine, AssistantPanel, AssistantTarget, CodexSettings } from '../shared/types.js'
import { registerCollaborationTasks } from './CollaborationTasks.js'
import { registerClaudeStats } from './ClaudeStats.js'

export const inject = ['slots', 'locale', 'uiConversation', 'modelDirectories', 'remote:zerowallClaudeCode']

type ClaudeCodeRemote = TypertRemoteNamespace<'zerowallClaudeCode'>

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(CLAUDE_NS, { zh, en }), 'claude-code: dictionaries')
  registerClaudeStats(ctx)
  const remote = ctx.get('remote:zerowallClaudeCode') as ClaudeCodeRemote & ClaudeCodeSettingsRemote & {
    assistantSelect(sessionId: SessionId, target: AssistantTarget, choiceId: string): Promise<RemoteResult<AssistantTarget>>
    assistantPanel(skipRuntime?: boolean): Promise<RemoteResult<AssistantPanel>>
    assistantSetChatDefault(engine: AssistantEngine, choice: string): Promise<RemoteResult<AssistantPanel>>
    assistantSaveCodexSettings(settings: CodexSettings): Promise<RemoteResult<AssistantPanel>>
    assistantCollaborate(enabled: boolean): Promise<RemoteResult<AssistantPanel>>
    prepareCodex(rollback: boolean): Promise<RemoteResult<AssistantPanel>>
    readTranscript(sessionId: SessionId, turn: number, step: number): Promise<RemoteResult<import('../shared/types.js').ClaudeTranscript | null>>
    permissionView(sessionId: SessionId): Promise<RemoteResult<ClaudePermissionView>>
    permissionSet(sessionId: SessionId, value: string): Promise<RemoteResult<ClaudePermissionView>>
  }
  ctx.slots.inject('conversation.input.permission', () => ctx.slots.register({
    name: 'conversation.input.permission', priority: -20, locale: CLAUDE_NS,
    inject: (sessionId: SessionId) => ({
      loadPermission: () => unwrap(remote.permissionView(sessionId)),
      selectPermission: (value: string) => unwrap(remote.permissionSet(sessionId, value)),
    }),
  }, ClaudePermissionSelect))
  const uiConversation = ctx.get('uiConversation') as { events: { register(definition: typeof claudeTranscriptDefinition): () => void } } | undefined
  if (uiConversation) ctx.effect(() => uiConversation.events.register(claudeTranscriptDefinition), 'claude-code: transcript node')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({ name: 'conversation.chat.node', key: 'zerowall-claude-transcript',
    inject: (sessionId: SessionId) => ({ readTranscript: (turn: number, step: number) => unwrap(remote.readTranscript(sessionId, turn, step)) }),
  }, ClaudeTranscriptNode))
  void unwrap(remote.settingsGet()).then(settings => applyClaudeMarkdownTheme(settings.prose ?? 'plain')).catch(() => undefined)
  const defaults = assistantDefaults()
  const load = () => defaults.publish(unwrap(remote.assistantPanel()))
  const catalog = () => defaults.publish(unwrap(remote.assistantPanel(true)))
  ctx.effect(() => {
    const source = ctx.modelDirectories.catalogState
    const refresh = () => {
      const state = source.getSnapshot()
      if (state.status === 'ready') void catalog().catch(() => { /* Send and selection check the live catalog again. */ })
      else if (!state.value) defaults.clear()
    }
    const stop = source.subscribe(refresh)
    refresh()
    return () => { stop(); defaults.clear() }
  }, 'claude-code: new chat defaults')
  const account = () => { ctx.emit('settings/open-section', 'zerowall-account') }
  const runtime = (engine?: AssistantEngine) => {
    ctx.emit('settings/open-section', engine === 'codex' ? 'zerowall-codex' : engine === 'claude' ? 'zerowall-claude-code' : 'zerowall-assistants')
  }
  const assistants: AssistantSettingsActions = {
    load, account, runtime,
    setChatDefault: (engine, choice) => defaults.publish(unwrap(remote.assistantSetChatDefault(engine, choice))),
    saveCodexSettings: settings => defaults.publish(unwrap(remote.assistantSaveCodexSettings(settings))),
    collaborate: enabled => unwrap(remote.assistantCollaborate(enabled)),
    prepareCodex: rollback => unwrap(remote.prepareCodex(rollback)),
  }
  registerAssistantModels(ctx, {
    load: catalog, initial: defaults.initial,
    select: async (session, selection, choice) => {
      const result = await remote.assistantSelect(session.sessionId, selection, choice)
      return result.ok ? { ok: true, value: undefined } : result
    },
  })
  const settingsApi: ClaudeCodeSettingsApi & { assistants: AssistantSettingsActions } = {
    assistants,
    status: async () => unwrap(remote.settingsStatus()),
    install: async () => unwrap(remote.settingsInstall()),
    rollback: async () => unwrap(remote.settingsRollback()),
    uninstall: async () => unwrap(remote.settingsUninstall()),
    globalSettings: async () => unwrap(remote.settingsGlobalGet()),
    updateGlobalSettings: async changes => {
      const next = await unwrap(remote.settingsGlobalUpdate(changes))
      const prose = next.settings.find(setting => setting.key === 'prose')?.value
      if (prose === 'plain' || prose === 'enhanced') applyClaudeMarkdownTheme(prose)
      return next
    },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'zerowall-claude-code', order: 35, locale: CLAUDE_NS,
    label: () => ctx.locale.bind(CLAUDE_NS)('nav'),
    inject: () => settingsApi,
  }, ClaudeCodeSettingsSection))
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: '@zerowall/dsh-claude-coderun',
  }, ({ view }: PluginConfigViewProps) => view === 'page'
    ? createElement(AssistantSettings, { ...assistants, t: ctx.locale.bind(CLAUDE_NS) }) : null))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'zerowall-assistants', order: 34, locale: CLAUDE_NS,
    label: () => ctx.locale.bind(CLAUDE_NS)('assistants'),
    inject: () => assistants,
  }, AssistantSettings))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'zerowall-codex', order: 36, locale: CLAUDE_NS,
    label: () => ctx.locale.bind(CLAUDE_NS)('assistantCodex'),
    inject: () => ({ ...assistants, engine: 'codex' as const }),
  }, AssistantSettings))
  registerCollaborationTasks(ctx)
}

type ClaudeCodeSettingsRemote = {
  settingsStatus: () => Promise<RemoteResult<Awaited<ReturnType<ClaudeCodeSettingsApi['status']>>>>
  settingsInstall: () => Promise<RemoteResult<Awaited<ReturnType<ClaudeCodeSettingsApi['install']>>>>
  settingsRollback: () => Promise<RemoteResult<Awaited<ReturnType<ClaudeCodeSettingsApi['rollback']>>>>
  settingsUninstall: () => Promise<RemoteResult<Awaited<ReturnType<ClaudeCodeSettingsApi['uninstall']>>>>
  settingsGet: () => Promise<RemoteResult<ClaudeNativeSettings>>
  settingsUpdate: (input: Partial<ClaudeNativeSettings>) => Promise<RemoteResult<ClaudeNativeSettings>>
  settingsGlobalGet: () => Promise<RemoteResult<ClaudeGlobalSettingsView>>
  settingsGlobalUpdate: (changes: Record<string, string>) => Promise<RemoteResult<ClaudeGlobalSettingsView>>
}

const unwrap = async <T,>(operation: Promise<RemoteResult<T>>): Promise<T> => {
  const result = await operation
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

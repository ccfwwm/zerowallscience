/** Engine-specific model choices and authorization for the active conversation. */
import { useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AssistantActions, AssistantChoice, AssistantEngine, AssistantPanel } from '../shared/types.js'
import { CLAUDE_NS } from './locales.js'
import css from './AssistantModelSelect.module.css'

type Labels = PropsLocale<typeof CLAUDE_NS>
type Listener = (panel: AssistantPanel | undefined, reveal: boolean) => void
type Actions = Pick<AssistantActions, 'load' | 'authorize'> & {
  account(): void
  settings(engine: AssistantEngine): void
  subscribe(listener: Listener): () => void
}
type Props = PropsRuntime<'conversation.input.right'> & Labels & Actions

function managedEngine(preset: unknown, selection: ModelSelectionProjection | undefined) {
  if (preset === 'codex') return 'codex'
  if (preset !== 'claude') return
  const provider = (selection?.next ?? selection?.lastUsed)?.provider
  if (provider && !provider.startsWith('zerowall-ai-cloud-') && /anthropic|claude/iu.test(provider)) return
  return 'claude'
}

function sessionEngine(session: SessionFace) {
  return managedEngine(session.projections.faceOf('agentPreset').getSnapshot(),
    session.projections.faceOf('modelSelection').getSnapshot() as ModelSelectionProjection | undefined)
}

/**
 * Check the current grant before dispatch, including after a user dismissed the first recommendation.
 * @param ctx - Client plugin scope.
 * @param actions - Local account and runtime actions.
 * @returns The authorization writer shared with Settings so mounted selectors update on success.
 */
export function registerAssistantModels(ctx: Context, actions: Omit<Actions, 'subscribe'>): AssistantActions['authorize'] {
  const listeners = new Map<SessionId, Set<Listener>>()
  const authorize: AssistantActions['authorize'] = async (engine, id) => {
    const panel = await actions.authorize(engine, id)
    for (const group of listeners.values()) for (const update of group) update(panel, false)
    return panel
  }
  ctx.on('conversation/model-control', session => {
    const engine = sessionEngine(session)
    if (!engine) return
    return async signal => {
      const t = ctx.locale.bind(CLAUDE_NS)
      const panel = await actions.load().catch(() => undefined)
      if (signal.aborted || sessionEngine(session) !== engine) return t('modelChanged')
      const approved = panel?.connected && panel.choices.some(choice => choice.engine === engine && choice.approved)
      for (const update of listeners.get(session.sessionId) ?? []) update(panel, !approved)
      if (!panel) return t('assistantError')
      if (!approved) return t('modelRequired')
    }
  })
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'zerowall-assistant-model', order: 100, locale: CLAUDE_NS,
    inject: (sessionId: SessionId) => ({
      ...actions, authorize,
      subscribe: (listener: Listener) => {
        const group = listeners.get(sessionId) ?? new Set<Listener>()
        listeners.set(sessionId, group)
        group.add(listener)
        return () => {
          group.delete(listener)
          if (group.size === 0) listeners.delete(sessionId)
        }
      },
    }),
  }, AssistantModelSelect))
  return authorize
}

/**
 * Leave standard modes and manually configured Messages routes with their own model selector.
 * @param props - Session projections and group authorization operations.
 * @returns A selector for the managed engine, when applicable.
 */
export function AssistantModelSelect(props: Props) {
  const engine = managedEngine(props.useProjection('agentPreset'), props.useProjection('modelSelection'))
  const sessionId = props.useSession(session => session.sessionId)
  return engine ? <ModelMenu {...props} engine={engine} key={sessionId + '/' + engine} /> : null
}

function ModelMenu({ t, load, authorize, account, settings, subscribe, useSession, engine }: Props & { engine: AssistantEngine }) {
  const blank = useSession(session => session.blank)
  const running = useSession(session => session.running)
  const [panel, setPanel] = useState<AssistantPanel>()
  const [phase, setPhase] = useState<'loading' | 'ready' | 'saving' | 'failed'>('loading')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const revision = useRef(0)
  const first = useRef(true)
  const label = t(engine === 'claude' ? 'assistantClaude' : 'assistantCodex')
  const choices = panel?.connected ? panel.choices.filter(row => row.engine === engine) : []
  const approved = choices.find(choice => choice.approved)
  const close = () => { first.current = false; setOpen(false); setQuery('') }
  const refresh = async (initial: boolean) => {
    const request = ++revision.current
    setPhase('loading')
    const next = await load().catch(() => undefined)
    if (request !== revision.current) return
    setPanel(next)
    setPhase(next ? 'ready' : 'failed')
    if (initial && first.current && !next?.choices.some(choice => choice.engine === engine && choice.approved)) setOpen(true)
  }
  useEffect(() => {
    const dispose = subscribe((next, reveal) => {
      ++revision.current
      setPanel(next)
      setPhase(next ? 'ready' : 'failed')
      if (reveal) { setQuery(''); setOpen(true) }
    })
    void refresh(true)
    return () => { ++revision.current; dispose() }
  }, [load, subscribe, engine])

  const sameRoute = (choice: AssistantChoice) => !!approved?.routeId && choice.routeId === approved.routeId
  const allowed = (choice: AssistantChoice) => !running && (blank || !approved || choice.approved || sameRoute(choice))
  const rate = (choice: AssistantChoice) => choice.multiplier === undefined ? t('assistantUnknown') : choice.multiplier + '×'
  const choose = async (id: string) => {
    if (id === 'retry') { await refresh(false); return }
    if (id === 'account') { close(); account(); return }
    if (id === 'settings') { close(); settings(engine); return }
    if (id === 'later') { close(); return }
    const choice = choices.find(row => row.id === id)
    if (phase !== 'ready' || !choice || !allowed(choice)) return
    if (choice.approved) { close(); return }
    if (approved && !sameRoute(choice) && !window.confirm(t('modelConfirm', {
      engine: label, group: choice.group, model: choice.model, rate: rate(choice),
    }))) return
    const request = ++revision.current
    setPhase('saving')
    const next = await authorize(engine, id).catch(() => undefined)
    if (next?.choices.some(row => row.engine === engine && row.id === id && row.approved)) {
      if (request === revision.current) { setPanel(next); setPhase('ready') }
      close()
    } else if (request === revision.current) { setPanel(undefined); setPhase('failed') }
  }

  const items: MenuEntry[] = []
  const footer: MenuEntry[] = []
  if (phase === 'loading' || phase === 'saving') {
    items.push({ id: 'busy', disabled: true, label: t(phase === 'saving' ? 'modelSaving' : 'assistantLoad') })
  } else if (phase === 'failed' || !panel) {
    items.push({ id: 'failed', disabled: true, label: <span role="alert" className={css.hint}>{t('modelError')}</span> })
    footer.push({ id: 'retry', label: t('modelRetry') })
  } else if (!panel.connected || !choices.length) {
    items.push({ id: 'empty', disabled: true, label: <span className={css.hint}>{t(panel.outdatedAccount ? 'assistantOld' : panel.connected ? 'assistantMissing' : 'assistantConnect')}</span> })
    footer.push({ id: 'account', label: t('assistantAccount') }, { id: 'retry', label: t('modelRetry') })
  } else {
    const filter = query.trim().toLowerCase()
    const matches = choices.filter(row => (row.group + ' ' + row.model).toLowerCase().includes(filter))
    if (matches.length) items.push({ type: 'label', id: 'heading', text: t('modelAuthorize', { engine: label }) })
    for (const choice of matches) {
      items.push({ id: choice.id, disabled: !allowed(choice), label: <span className={css.item}>
        <span className={css.copy}><strong>{choice.model}</strong><span>{choice.group} · {rate(choice)}</span></span>
        {!approved && choice.id === choices[0]?.id && <span className={css.tag}>{t('modelRecommended')}</span>}
      </span> })
    }
    if (running || !blank) footer.push({ id: 'limits', disabled: true, label: <span className={css.hint}>
      {t(running ? 'modelBusy' : approved ? 'modelChange' : 'modelHistory')}
    </span> })
  }
  footer.push({ id: 'settings', label: t(engine === 'claude' ? 'assistantClaudeSettings' : 'assistantCodexSettings') })
  if (!approved) footer.push({ id: 'later', label: t('modelSkip') })
  const title = approved ? approved.group + ' · ' + approved.model + ' · ' + rate(approved) : t('modelChoose')
  return <Menu portal side="top" align="end" open={open} items={items} selectedId={approved?.id} footer={footer}
    maxVisibleRows={7} listClassName={css.menu} onClose={close} onSelect={id => void choose(id)}
    search={phase === 'ready' && choices.length > 6 ? {
      value: query, onChange: setQuery, label: t('modelSearch'), clearLabel: t('modelClear'), emptyMessage: t('modelMissing'),
    } : undefined}
    anchor={<button type="button" className={css.trigger} aria-haspopup="menu" aria-expanded={open}
      aria-label={t('modelPicker', { engine: label, model: title })} title={title} disabled={phase === 'saving'}
      onKeyDown={event => {
        if (!open && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          setOpen(true)
          void refresh(false)
        }
      }}
      onClick={() => {
        if (open) close()
        else { setOpen(true); void refresh(false) }
      }}>
      {approved && <span className={css.group} aria-hidden="true">{approved.group}</span>}
      <span>{approved?.model ?? t('modelChoose')}</span>
      <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
    </button>} />
}

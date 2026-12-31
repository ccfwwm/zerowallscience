/** External assistant tasks share Chat's turn reader, including while their rows are folded. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteNamespace } from '@deepseek-ai/dsh-typert-protocol'
import type { ChatNodeStore, ToolCallBlock, ToolChatData } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconAgentsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TaskNavigation } from './task-navigation.js'
import css from './CollaborationTasks.module.css'

const NS = 'zerowall.collaboration'
const TAB = 'zerowall-collaboration'
const zh = {
  title: '协作任务', claude: 'Claude Code', codex: 'Codex', preparing: '准备中', start: '运行中',
  finished: '已完成', failed: '未完成', interrupted: '已中断', show: '查看任务', inspect: '查看调用',
  result: '执行结果', prompt: '任务说明', stop: '停止任务', stopping: '正在停止',
  stopFailed: '未能确认任务已停止，请检查当前状态后重试。', empty: '当前没有协作任务。可从对话中的任务摘要查看历史结果。',
}
const en: Record<keyof typeof zh, string> = {
  title: 'Collaboration tasks', claude: 'Claude Code', codex: 'Codex', preparing: 'Preparing', start: 'Running',
  finished: 'Completed', failed: 'Failed', interrupted: 'Interrupted', show: 'View task', inspect: 'Inspect call',
  result: 'Result', prompt: 'Instructions', stop: 'Stop task', stopping: 'Stopping',
  stopFailed: 'Could not confirm that the task stopped. Check its status and try again.', empty: 'No active tasks. Open a task summary in the conversation to see an earlier result.',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'zerowall.collaboration': keyof typeof zh }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    'zerowall-collaboration': { readonly selectedTask: Task }
  }
}

const engines = new Map<string, Engine>([['claude_subagent', 'claude'], ['zerowall_codex_subagent', 'codex']])
type Engine = 'claude' | 'codex'
type Task = {
  id: string
  engine: Engine
  phase: 'preparing' | 'start' | 'finished' | 'failed' | 'interrupted'
  title: string
  prompt: string
  result: string
  model?: string
}
type Labels = PropsLocale<typeof NS>
type Start = (view: ChatNodeStore, turn: number, id: string) => void
type Observer = PropsRuntime<'conversation.input.overlay'> & { start: Start }
type Panel = PropsRuntime<'sidebar.right.pane.tab'> & Labels & { stop: (engine: Engine) => Promise<RemoteResult<boolean>> }
type Summary = ToolCallViewProps & Labels & { show: (task: Task) => void }
const empty: readonly ToolChatData[] = []
const unavailable = { subscribe: () => () => {}, getSnapshot: () => empty }

function useLatestTools({ useConversation, useSession }: Pick<Observer, 'useConversation' | 'useSession'>) {
  const nodes = useConversation(s => s.views.get('chat')?.nodes)
  const turn = useConversation(s => s.views.get('chat')?.timeline.turnOrder.at(-1))
  const source = nodes && turn !== undefined ? nodes.turnDataSource(turn, 'tool-call') : unavailable
  const tools = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  return { tools, nodes, turn, running: useSession(s => s.running) }
}

function TaskObserver(props: Observer) {
  const { tools, nodes, turn, running } = useLatestTools(props)
  const { start } = props
  useEffect(() => {
    if (!running || !nodes || turn === undefined) return
    for (const { root } of tools) {
      if ('phase' in root && root.phase === 'start' && engines.has(root.name)) start(nodes, turn, root.callId)
    }
  }, [tools, start, nodes, turn, running])
  return null
}

function readTask(block: ToolCallBlock, running: boolean): Task | undefined {
  const engine = engines.get(block.name)
  if (!engine) return
  let phase: Task['phase']
  if ('phase' in block) phase = running ? block.phase : 'interrupted'
  else if (block.isError && block.error?.code === 'ASSISTANT_STOPPED') phase = 'interrupted'
  else phase = block.isError ? 'failed' : 'finished'
  return {
    id: block.callId, engine, phase, model: block.args.text('model'),
    title: block.args.text('description')?.trim() ?? '', prompt: block.args.text('prompt') ?? '',
    result: 'content' in block ? block.content.flatMap(chunk => chunk.type === 'text' ? [chunk.text] : []).join('\n') : '',
  }
}

function TaskRow(props: Summary) {
  const { block, t, show, inspect } = props
  const task = readTask(block, props.useSession(s => s.running))
  if (!task) return null
  return <div className={css.line}>
    <button type="button" className={css.summary} onClick={() => show(task)} title={t('show')}>
      <IconAgentsOutlineRegular size={16} />
      <span>{t(task.engine)}</span>
      <span className={css.description}>{task.title}</span>
      <span className={css.status} data-status={task.phase}>{t(task.phase)}</span>
    </button>
    {inspect && <button className={css.action} type="button" onClick={inspect}>{t('inspect')}</button>}
  </div>
}

function TaskCard({ task, t, stop }: Pick<Panel, 't' | 'stop'> & { task: Task }) {
  const [stopping, setStopping] = useState<'idle' | 'waiting' | 'failed'>('idle')
  const cancel = async () => {
    if (stopping === 'waiting') return
    setStopping('waiting')
    try {
      const reply = await stop(task.engine)
      if (!reply.ok || !reply.value) setStopping('failed')
    } catch {
      setStopping('failed')
    }
  }
  return <article className={css.card}>
    <div className={css.line}>
      <span className={css.name}>{t(task.engine)}</span>
      <span className={css.status} data-status={task.phase}>{t(task.phase)}</span>
    </div>
    {task.title && <h3>{task.title}</h3>}
    {task.model && <span className={css.model}>{task.model}</span>}
    {task.prompt && <details className={css.details}>
      <summary>{t('prompt')}</summary>
      <p>{task.prompt}</p>
    </details>}
    {task.result && <details className={css.details} open>
      <summary>{t('result')}</summary>
      <p>{task.result}</p>
    </details>}
    {task.phase === 'start' && <>
      <button type="button" className={css.action} onClick={() => void cancel()} disabled={stopping === 'waiting'}>
        {t(stopping === 'waiting' ? 'stopping' : 'stop')}
      </button>
      {stopping === 'failed' && <span role="alert">{t('stopFailed')}</span>}
    </>}
  </article>
}

function TaskPanel(props: Panel) {
  const { tools, running } = useLatestTools(props)
  const params = props.useTabInfo().tab.navigation.params
  const selected = params && 'selectedTask' in params ? params.selectedTask : undefined
  const tasks: Task[] = []
  for (const { root } of tools) {
    const task = readTask(root, running)
    if (task) tasks.push(task)
  }
  if (selected) {
    const current = tasks.findIndex(task => task.id === selected.id)
    if (current >= 0) tasks.unshift(...tasks.splice(current, 1))
    else if (selected.phase !== 'start' && selected.phase !== 'preparing') tasks.unshift(selected)
  }
  return <section className={css.panel} aria-label={props.t('title')}>
    {tasks.length === 0 && <p>{props.t('empty')}</p>}
    {tasks.map(task => <TaskCard key={task.id} task={task} stop={props.stop} t={props.t} />)}
  </section>
}

/**
 * Register only when the native right pane can display task details.
 * @param ctx - Client plugin scope owning the two delegated engines.
 */
export function registerCollaborationTasks(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'collaboration: dictionaries')
  const remote = ctx.get('remote:zerowallClaudeCode') as TypertRemoteNamespace<'zerowallClaudeCode'> & {
    stopDelegation(sessionId: SessionId, engine: Engine): Promise<RemoteResult<boolean>>
  }
  ctx.inject(['sidebarRightTabs', 'sidebarRight'], scope => {
    const sidebar = scope.sidebarRight
    const navigation = new TaskNavigation()
    scope.effect(() => scope.sidebarRightTabs.register({ kind: TAB, id: TAB, title: () => scope.locale.bind(NS)('title') }))
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: TAB, locale: NS,
      inject: (sessionId: SessionId) => ({ stop: (engine: Engine) => remote.stopDelegation(sessionId, engine) }),
    }, TaskPanel))
    scope.slots.inject('conversation.input.overlay', () => scope.slots.register({
      name: 'conversation.input.overlay', id: TAB,
      inject: (sessionId: SessionId) => ({
        start: (view: ChatNodeStore, turn: number, id: string) => {
          if (navigation.shouldReveal(view, turn, id, {
            foreground: sidebar.mounted.getSnapshot() === sessionId,
            wide: window.matchMedia('(min-width: 1024px)').matches,
            occupied: sidebar.isExpanded(),
          })) sidebar.openTab(TAB)
        },
      }),
    }, TaskObserver))
    scope.slots.inject('tool.call.toolview', function* () {
      for (const key of engines.keys()) {
        yield scope.slots.register({
          name: 'tool.call.toolview', key, locale: NS,
          inject: (sessionId: SessionId) => ({
            show: (task: Task) => sidebar.openTabIn(sessionId, TAB, { params: { selectedTask: task } }),
          }),
        }, TaskRow)
      }
    })
  })
}

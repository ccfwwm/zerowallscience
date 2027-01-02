/** AI Cloud supplies the chat catalog. Preferences select defaults without restricting chat. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { managedAssistant } from '../shared/assistant-model.js'
import type { AssistantChoice, AssistantEngine, CodexSettings } from '../shared/types.js'
import { parseCodexSettings } from './codex-settings.js'
import type { ClaudeSelection } from './route.js'

export interface AccountView {
  status: string
  email?: string
  gatewayBaseUrl?: string
  balance?: number
  balanceFreshness?: string
  credentialState?: string
  groups?: { groupId: string; rateMultiplier?: number }[]
  models: { providerId: string; groupId: string; groupName: string; modelId: string; capability?: string; stale?: boolean; reasoningEfforts?: string[] }[]
}

export interface AccountReader {
  cached(): Promise<AccountView>
  /** Older AI Cloud plugins only publish snapshots and account changes. */
  identityRevision?(): number
}

interface Preferences {
  collaboration: boolean
  chatDefaults?: Partial<Record<AssistantEngine, string>>
  codexSettings?: CodexSettings
}

export interface AuthorizedRoute extends ClaudeSelection {
  owner: string
  gateway: string
  groupId: string
  choiceId: string
  routeId: string
  /** Previous releases bound history to the selected model, including the route. */
  legacyGrants: ReadonlySet<string>
  /** Old native bindings do not store an owner separately. */
  ownerGrants: ReadonlySet<string>
  binding: number
  revision?: number
}

function fingerprint(values: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

// Labels guide the initial suggestion only. They never grant access or trigger a retry.
function groupRank(row: AssistantChoice): number {
  if (/逆向|试用|免费|实验|\b(?:free|experimental|trial)\b/iu.test(row.group)) return 3
  const native = row.engine === 'codex' ? /codex/iu : /claude/iu
  if (!native.test(row.group)) return 2
  return /专用/iu.test(row.group) || row.engine === 'codex' && /codex[\s._-]*pro\b/iu.test(row.group) ? 0 : 1
}

function modelRank(row: AssistantChoice): number {
  if (row.engine === 'claude') return /claude-haiku/iu.test(row.model) ? 0 : 1
  return /(?:preview|spark|test)/iu.test(row.model) ? 1 : 0
}

type GroupChoice = AssistantChoice & { groupId: string }

/**
 * Resolve the managed routes currently available to each assistant.
 * @param account - Host account snapshot.
 * @returns Compatible chat models with the current group and rate.
 */
export function assistantChoices(account: AccountView): GroupChoice[] {
  if (account.credentialState === 'missing' || account.credentialState === 'invalid' || account.status !== 'signedIn' || !account.email || !account.gatewayBaseUrl) return []
  const owner = ownerOf(account)
  const groups = account.groups && new Map(account.groups.map(group => [group.groupId, group]))
  const rows: GroupChoice[] = []
  for (const model of account.models) {
    if (model.stale || (model.capability && model.capability !== 'chat')) continue
    const engine = managedAssistant(model.providerId, model.modelId)
    if (!engine) continue
    // Early snapshots only named a group on each model. An explicit catalog still governs access.
    if (!model.groupId || groups && !groups.has(model.groupId)) continue
    const multiplier = groups?.get(model.groupId)?.rateMultiplier
    if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier < 0)) continue
    const id = fingerprint([owner, engine, model.groupId, model.providerId, model.modelId, multiplier])
    const routeId = fingerprint([owner, engine, model.groupId, model.providerId, multiplier])
    rows.push({ id, routeId, engine, provider: model.providerId, groupId: model.groupId, group: model.groupName,
      model: model.modelId, multiplier })
  }
  return rows.sort((a, b) => Number(a.multiplier === undefined) - Number(b.multiplier === undefined)
    || groupRank(a) - groupRank(b) || (a.multiplier ?? 0) - (b.multiplier ?? 0)
    || b.engine.localeCompare(a.engine, 'en') || modelRank(a) - modelRank(b)
    || b.model.localeCompare(a.model, 'en', { numeric: true }))
}

function ownerOf(account: AccountView): string {
  return fingerprint([account.gatewayBaseUrl, account.email])
}

export class AssistantError extends HarnessError {
  constructor(code: 'ASSISTANT_ACCOUNT' | 'ASSISTANT_DISABLED' | 'ASSISTANT_CHANGED' | 'ASSISTANT_PREFERENCES' | 'ASSISTANT_BALANCE' | 'ASSISTANT_BUSY' | 'ASSISTANT_HISTORY' | 'ASSISTANT_PENDING', cause?: unknown) {
    super({
      ASSISTANT_ACCOUNT: '请登录 ZeroWall 云账号并同步模型后再试。',
      ASSISTANT_DISABLED: '智能协作已关闭。可以直接选择此助手开启主会话。',
      ASSISTANT_CHANGED: '账号、节点、分组、模型或倍率已变化，请刷新模型列表后重试。',
      ASSISTANT_PREFERENCES: '无法读取或保存协作偏好，请检查应用数据目录权限。',
      ASSISTANT_BALANCE: 'AI 云平台余额不足，请检查余额后再试。',
      ASSISTANT_BUSY: '该助手已有任务正在运行，请等待完成或先停止当前任务。',
      ASSISTANT_PENDING: '上次任务结果尚未确认。请先检查工作区和原会话记录，避免重复执行。',
      ASSISTANT_HISTORY: '无法恢复此会话。请检查原账号、服务节点和项目目录，或新建会话。',
    }[code], code, { cause })
  }
}

/** Keep chat preferences separate from account credentials and per-session selections. */
export class AssistantRoutes {
  private prefs: Preferences = { collaboration: true }
  private account?: AccountView
  private updated = 0
  private binding = 0
  private identity?: string
  private live?: AccountView
  private readonly ready: Promise<void>
  private pending: Promise<void>
  private failure?: AssistantError
  private readonly path: string
  constructor(private readonly root: string, private readonly source: () => AccountReader | undefined) {
    this.path = join(root, 'assistant-grants.json')
    this.ready = this.read().catch(cause => { this.failure = new AssistantError('ASSISTANT_PREFERENCES', cause) })
    this.pending = this.ready
  }

  private async read(): Promise<void> {
    try {
      const stat = await lstat(this.path)
      if (!stat.isFile() || stat.size > 256 * 1024) throw new AssistantError('ASSISTANT_PREFERENCES')
      const data = JSON.parse(await readFile(this.path, 'utf8'))
      if (data?.schema !== 1 || typeof data.collaboration !== 'boolean') throw new AssistantError('ASSISTANT_PREFERENCES')
      const chat = data.chatDefaults
      if (chat !== undefined && (!chat || typeof chat !== 'object' || Array.isArray(chat))) throw new AssistantError('ASSISTANT_PREFERENCES')
      for (const id of [chat?.claude, chat?.codex]) if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id))) throw new AssistantError('ASSISTANT_PREFERENCES')
      // Legacy per-engine IDs recorded approvals, not explicit preferences for new chats.
      this.prefs = { collaboration: data.collaboration,
        chatDefaults: { claude: chat?.claude, codex: chat?.codex },
        codexSettings: data.codexSettings === undefined ? undefined : parseCodexSettings(data.codexSettings) }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
    }
  }

  private write(update: () => Partial<Preferences>): Promise<void> {
    const operation = this.pending.then(async () => {
      if (this.failure) throw this.failure
      const next = { ...this.prefs, ...update() }
      const tmp = this.path + '.' + randomUUID()
      try {
        await mkdir(this.root, { recursive: true, mode: 0o700 })
        const json = JSON.stringify({ schema: 1, ...next })
        if (Buffer.byteLength(json) > 256 * 1024) throw new AssistantError('ASSISTANT_PREFERENCES')
        await writeFile(tmp, json, { flag: 'wx', mode: 0o600 })
        await rename(tmp, this.path)
        this.prefs = next
      } catch (cause) {
        await rm(tmp, { force: true }).catch(() => undefined)
        throw new AssistantError('ASSISTANT_PREFERENCES', cause)
      }
    })
    this.pending = operation.catch(() => undefined)
    return operation
  }

  get connected(): boolean { return this.account?.status === 'signedIn' }

  get enabled(): boolean { return !this.failure && this.prefs.collaboration }

  /** Look up explicit chat targets exactly. Only a missing selection uses the new-chat default. */
  available(engine: AssistantEngine, requested?: ClaudeSelection) {
    if (!this.account) return
    return this.match(assistantChoices(this.account), engine, requested)
  }

  private match(choices: GroupChoice[], engine: AssistantEngine, requested?: ClaudeSelection) {
    if (requested) return choices.find(row => row.engine === engine && row.provider === requested.provider && row.model === requested.model)
    return choices.find(row => row.engine === engine && row.id === this.prefs.chatDefaults?.[engine]) ?? choices.find(row => row.engine === engine)
  }

  selection(engine: AssistantEngine): ClaudeSelection | undefined {
    const row = this.available(engine)
    if (row) return { provider: row.provider, model: row.model }
  }

  /** Follow the running chat. A pending next-turn selection never retargets current work. */
  delegation(engine: AssistantEngine, active?: ClaudeSelection, used?: ClaudeSelection): ClaudeSelection | undefined {
    if (!this.account) return
    const choices = assistantChoices(this.account)
    const current = active && choices.find(row => row.provider === active.provider && row.model === active.model)
    const selected = active && managedAssistant(active.provider, active.model) === engine ? active : used
    const row = selected ? this.match(choices, engine, selected) : choices.find(item => item.engine === engine && item.id === this.prefs.chatDefaults?.[engine])
      ?? choices.find(item => item.engine === engine && item.groupId === current?.groupId)
      ?? choices.find(item => item.engine === engine)
    if (!row) return
    const supported = this.account.models.find(item => item.providerId === row.provider && item.modelId === row.model)?.reasoningEfforts
    if (selected?.reasoningEffort) return { provider: row.provider, model: row.model, reasoningEffort: selected.reasoningEffort }
    const effort = (engine === 'codex' ? this.codexSettings.effort : undefined) ?? active?.reasoningEffort
    const compatible = effort && (supported ? supported.includes(effort) : ['low', 'medium', 'high', 'xhigh'].includes(effort))
    return { provider: row.provider, model: row.model, ...(compatible ? { reasoningEffort: effort } : {}) }
  }

  private observe(view?: AccountView): boolean {
    const identity = view && fingerprint([view.status, ownerOf(view), view.credentialState === 'invalid' || view.credentialState === 'missing'])
    const changed = this.identity !== identity
    if (changed) ++this.binding
    this.identity = identity
    this.account = view
    return changed
  }

  update(view: AccountView): boolean {
    this.updated++
    this.live = view
    return this.observe(view)
  }

  disconnect(): void {
    this.updated++
    this.live = undefined
    this.observe()
  }

  clear(): Promise<void> {
    this.disconnect()
    return this.write(() => ({ chatDefaults: {} })).catch(cause => {
      this.failure = new AssistantError('ASSISTANT_PREFERENCES', cause)
      throw this.failure
    })
  }

  async refresh(): Promise<void> {
    await this.pending
    const source = this.source()
    if (!source) { this.disconnect(); return }
    const revision = source.identityRevision?.()
    const updated = this.updated
    const current = await source.cached()
    if (source !== this.source() || revision !== source.identityRevision?.()) throw new AssistantError('ASSISTANT_CHANGED')
    if (updated !== this.updated) return
    const live = this.live
    this.observe(live?.balanceFreshness === 'current' && ownerOf(live) === ownerOf(current) && live.balance === current.balance
      ? { ...current, balanceFreshness: 'current' } : current)
  }

  async panel() {
    await this.refresh()
    const choices = this.account ? assistantChoices(this.account) : []
    const chatDefaults: Preferences['chatDefaults'] = {}
    for (const row of choices) {
      if (row.id === this.prefs.chatDefaults?.[row.engine]) chatDefaults[row.engine] = row.id
    }
    return { chatDefaults, connected: this.connected, collaboration: this.enabled, preferencesUnavailable: !!this.failure,
      choices }
  }

  async setChatDefault(engine: AssistantEngine, id: string): Promise<void> {
    if ((engine !== 'claude' && engine !== 'codex') || typeof id !== 'string') throw new AssistantError('ASSISTANT_CHANGED')
    await this.refresh()
    await this.write(() => {
      const reset = id === ''
      if (!reset && (!this.account || !assistantChoices(this.account).some(row => row.engine === engine && row.id === id))) {
        throw new AssistantError('ASSISTANT_CHANGED')
      }
      return { chatDefaults: { ...this.prefs.chatDefaults, [engine]: reset ? undefined : id } }
    })
  }

  get codexSettings(): CodexSettings { return this.prefs.codexSettings ?? {} }

  async saveCodexSettings(value: CodexSettings): Promise<void> {
    const codexSettings = parseCodexSettings(value)
    await this.write(() => ({ codexSettings }))
  }

  async collaborate(value: boolean): Promise<void> {
    if (typeof value !== 'boolean') throw new AssistantError('ASSISTANT_PREFERENCES')
    await this.write(() => ({ collaboration: value }))
  }

  async require(engine: AssistantEngine, delegated: boolean, requested?: ClaudeSelection): Promise<AuthorizedRoute> {
    await this.refresh()
    if (delegated && !this.enabled) throw new AssistantError('ASSISTANT_DISABLED')
    const source = this.source()
    const snapshot = this.account
    if (!source || !snapshot?.gatewayBaseUrl || !snapshot.email || snapshot.status !== 'signedIn'
      || snapshot.credentialState === 'missing' || snapshot.credentialState === 'invalid') throw new AssistantError('ASSISTANT_ACCOUNT')
    if (snapshot.balanceFreshness === 'current' && snapshot.balance !== undefined && snapshot.balance <= 0) throw new AssistantError('ASSISTANT_BALANCE')
    const choices = assistantChoices(snapshot)
    const row = this.match(choices, engine, requested)
    if (!row) throw new AssistantError('ASSISTANT_CHANGED')
    const legacyGrants = new Set(choices.filter(choice => choice.routeId === row.routeId).map(choice => choice.id))
    const ownerGrants = new Set(choices.flatMap(choice => [choice.routeId, choice.id]))
    return { owner: ownerOf(snapshot), ownerGrants, gateway: snapshot.gatewayBaseUrl, groupId: row.groupId, choiceId: row.id,
      routeId: row.routeId, legacyGrants, provider: row.provider, model: row.model,
      ...(requested?.reasoningEffort ? { reasoningEffort: requested.reasoningEffort } : {}),
      binding: this.binding, revision: source.identityRevision?.() }
  }

  /** Re-read legacy snapshots after credential lookup when the provider cannot expose in-flight identity changes. */
  async verifyCredentials(engine: AssistantEngine, route: AuthorizedRoute): Promise<void> {
    if (route.revision === undefined) await this.refresh()
    this.check(engine, route, false)
  }

  /** Refuse credentials obtained while the account, model or quoted rate changed. */
  check(engine: AssistantEngine, route: AuthorizedRoute, delegated: boolean): void {
    if (delegated && !this.enabled) throw new AssistantError('ASSISTANT_DISABLED')
    const source = this.source()
    if (!source || route.binding !== this.binding || route.revision !== source.identityRevision?.()
      || this.available(engine, route)?.id !== route.choiceId) throw new AssistantError('ASSISTANT_CHANGED')
  }
}

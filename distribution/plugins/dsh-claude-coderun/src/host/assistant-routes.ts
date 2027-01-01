/** Per-device assistant approvals. Route identity includes the account, endpoint and quoted rate. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { managedAssistant } from '../shared/assistant-model.js'
import type { AssistantChoice, AssistantEngine } from '../shared/types.js'
import type { ClaudeSelection } from './route.js'

export interface AccountView {
  status: string
  email?: string
  gatewayBaseUrl?: string
  balance?: number
  balanceFreshness?: string
  credentialState?: string
  groups?: { groupId: string; rateMultiplier?: number }[]
  models: { providerId: string; groupId: string; groupName: string; modelId: string; capability?: string; stale?: boolean }[]
}

export interface AccountReader {
  cached(): Promise<AccountView>
  /** Older AI Cloud plugins only publish snapshots and account changes. */
  identityRevision?(): number
}

interface Preferences {
  collaboration: boolean
  claude?: string
  codex?: string
}

export interface AuthorizedRoute extends ClaudeSelection {
  owner: string
  gateway: string
  groupId: string
  grant: string
  routeId: string
  /** Previous releases bound history to the approved model, including the route. */
  legacyGrants: ReadonlySet<string>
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
 * @returns Compatible chat models with group and rate bound to each approval.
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
      model: model.modelId, multiplier, approved: false })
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
  constructor(code: 'ASSISTANT_AUTH' | 'ASSISTANT_DISABLED' | 'ASSISTANT_CHANGED' | 'ASSISTANT_PREFERENCES' | 'ASSISTANT_BALANCE' | 'ASSISTANT_BUSY' | 'ASSISTANT_HISTORY', cause?: unknown) {
    super({
      ASSISTANT_AUTH: '请在对话中选择可用的分组模型，或在「设置 → 助手与协作」中授权。若列表为空，请先登录并同步模型。',
      ASSISTANT_DISABLED: '智能协作已关闭。可以直接选择此助手开启主会话。',
      ASSISTANT_CHANGED: '账号、节点、分组、模型或倍率已变化，请刷新后重新确认。任务没有自动切换分组。',
      ASSISTANT_PREFERENCES: '无法读取或保存本机助手授权，请检查应用数据目录权限。',
      ASSISTANT_BALANCE: 'AI 云平台余额不足，请检查余额后再试。',
      ASSISTANT_BUSY: '该助手已有任务正在运行，请等待完成或先停止当前任务。',
      ASSISTANT_HISTORY: '此会话属于其他账号、节点或授权路由。请恢复原授权或新建会话。',
    }[code], code, { cause })
  }
}

/** The account plugin owns identity and credentials. This store only remembers consent identifiers. */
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
      if (!stat.isFile() || stat.size > 2048) throw new AssistantError('ASSISTANT_PREFERENCES')
      const data = JSON.parse(await readFile(this.path, 'utf8'))
      if (data?.schema !== 1 || typeof data.collaboration !== 'boolean') throw new AssistantError('ASSISTANT_PREFERENCES')
      for (const id of [data.claude, data.codex]) if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id))) throw new AssistantError('ASSISTANT_PREFERENCES')
      this.prefs = { collaboration: data.collaboration, claude: data.claude, codex: data.codex }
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
        await writeFile(tmp, JSON.stringify({ schema: 1, ...next }), { flag: 'wx', mode: 0o600 })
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

  get enabled(): boolean { return !this.failure && this.prefs.collaboration }

  /** Resolve a chat selection within the approved group, or the delegated default. */
  approved(engine: AssistantEngine, requested?: ClaudeSelection) {
    if (this.failure || !this.account || !this.prefs[engine]) return
    return this.match(assistantChoices(this.account), engine, requested)
  }

  private match(choices: GroupChoice[], engine: AssistantEngine, requested?: ClaudeSelection) {
    const id = this.prefs[engine]
    const saved = choices.find(item => item.engine === engine && item.id === id)
    if (!requested || !saved) return saved
    return choices.find(row => row.routeId === saved.routeId && row.provider === requested.provider && row.model === requested.model)
  }

  selection(engine: AssistantEngine): ClaudeSelection | undefined {
    const row = this.approved(engine)
    if (row) return { provider: row.provider, model: row.model }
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
    return this.write(() => ({ claude: undefined, codex: undefined })).catch(cause => {
      this.failure = new AssistantError('ASSISTANT_PREFERENCES', cause)
      throw this.failure
    })
  }

  async refresh(): Promise<void> {
    await this.pending
    if (this.failure) throw this.failure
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

  async panel(): Promise<{ choices: AssistantChoice[]; connected: boolean; collaboration: boolean }> {
    await this.refresh()
    const choices = this.account ? assistantChoices(this.account) : []
    return { connected: this.account?.status === 'signedIn', collaboration: this.enabled,
      choices: choices.map(({ groupId, ...choice }) => ({ ...choice, approved: choice.id === this.prefs[choice.engine] })) }
  }

  async authorize(engine: AssistantEngine, id: string): Promise<void> {
    if ((engine !== 'claude' && engine !== 'codex') || typeof id !== 'string') throw new AssistantError('ASSISTANT_AUTH')
    await this.refresh()
    await this.write(() => {
      if (id && (!this.account || !assistantChoices(this.account).some(row => row.id === id && row.engine === engine))) {
        throw new AssistantError('ASSISTANT_CHANGED')
      }
      return { [engine]: id || undefined }
    })
  }

  async collaborate(value: boolean): Promise<void> {
    if (typeof value !== 'boolean') throw new AssistantError('ASSISTANT_AUTH')
    await this.write(() => ({ collaboration: value }))
  }

  async require(engine: AssistantEngine, delegated: boolean, requested?: ClaudeSelection): Promise<AuthorizedRoute> {
    await this.refresh()
    if (delegated && !this.enabled) throw new AssistantError('ASSISTANT_DISABLED')
    const source = this.source()
    const snapshot = this.account
    const grant = this.prefs[engine]
    if (!source || !snapshot?.gatewayBaseUrl || !grant) throw new AssistantError('ASSISTANT_AUTH')
    if (snapshot.balanceFreshness === 'current' && snapshot.balance !== undefined && snapshot.balance <= 0) throw new AssistantError('ASSISTANT_BALANCE')
    const choices = assistantChoices(snapshot)
    const row = this.match(choices, engine, requested)
    if (!row || delegated && row.id !== grant) throw new AssistantError('ASSISTANT_CHANGED')
    const legacyGrants = new Set(choices.filter(choice => choice.routeId === row.routeId).map(choice => choice.id))
    return { owner: ownerOf(snapshot), gateway: snapshot.gatewayBaseUrl, groupId: row.groupId, grant,
      routeId: row.routeId, legacyGrants, provider: row.provider, model: row.model,
      binding: this.binding, revision: source.identityRevision?.() }
  }

  /** Re-read legacy snapshots after credential lookup when the provider cannot expose in-flight identity changes. */
  async verifyCredentials(engine: AssistantEngine, consent: AuthorizedRoute): Promise<void> {
    if (consent.revision === undefined) await this.refresh()
    this.check(engine, consent, false)
  }

  /** Refuse credentials obtained while the account, authorization or subscription changed. */
  check(engine: AssistantEngine, consent: AuthorizedRoute, delegated: boolean): void {
    if (delegated && !this.enabled) throw new AssistantError('ASSISTANT_DISABLED')
    const source = this.source()
    if (!source || consent.binding !== this.binding || consent.revision !== source.identityRevision?.()
      || consent.grant !== this.prefs[engine] || this.approved(engine, consent)?.routeId !== consent.routeId) throw new AssistantError('ASSISTANT_CHANGED')
  }
}

/** Per-device assistant approvals. Route identity includes the account, endpoint and quoted rate. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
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
  identityRevision(): number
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
  revision: number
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

/** Only model families with a compatible managed adapter enter the approval list. */
export function assistantChoices(account: AccountView): Array<AssistantChoice & { provider: string; groupId: string; routeId: string }> {
  if (account.credentialState === 'missing' || account.credentialState === 'invalid' || account.status !== 'signedIn' || !account.email || !account.gatewayBaseUrl) return []
  const rows: Array<AssistantChoice & { provider: string; groupId: string; routeId: string }> = []
  for (const model of account.models) {
    if (model.providerId.endsWith('-gemini') || model.stale || (model.capability && model.capability !== 'chat') || !model.providerId.startsWith('zerowall-ai-cloud-')) continue
    const group = account.groups?.find(item => item.groupId === model.groupId)
    if (!group) continue
    const family = model.modelId.replace(/^(?:anthropic|openai)\//iu, '')
    let engine: AssistantEngine
    if (/^claude/iu.test(family)) engine = 'claude'
    else if (/^(?:gpt|o[1-9]|chatgpt|codex)/iu.test(family) && !/^(?:gpt-image|codex-auto-review)/iu.test(family)) engine = 'codex'
    else continue
    if (engine === 'claude' ? /-(?:responses|completions)$/u.test(model.providerId) : /-(?:messages|completions)$/u.test(model.providerId)) continue
    const multiplier = group.rateMultiplier
    if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier < 0)) continue
    const id = fingerprint([ownerOf(account), engine, model.groupId, model.providerId, model.modelId, multiplier])
    const routeId = fingerprint([ownerOf(account), engine, model.groupId, model.providerId, multiplier])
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
      ASSISTANT_AUTH: '请在输入框的模型菜单中确认助手分组和模型。若列表为空，请先登录并同步模型。',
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

  /** Synchronous selection runs before the agent freezes a step's model. Execution checks live identity again. */
  approved(engine: AssistantEngine) {
    const id = this.prefs[engine]
    if (this.failure || !this.account || !id) return
    return assistantChoices(this.account).find(item => item.engine === engine && item.id === id)
  }

  selection(engine: AssistantEngine): ClaudeSelection | undefined {
    const row = this.approved(engine)
    if (row) return { provider: row.provider, model: row.model }
  }

  update(view: AccountView): void {
    this.updated++
    this.live = view
    this.account = view
  }

  clear(): Promise<void> {
    this.updated++
    this.live = undefined
    this.account = undefined
    return this.write(() => ({ claude: undefined, codex: undefined })).catch(cause => {
      this.failure = new AssistantError('ASSISTANT_PREFERENCES', cause)
      throw this.failure
    })
  }

  async refresh(): Promise<void> {
    await this.pending
    if (this.failure) throw this.failure
    const source = this.source()
    if (!source) { this.account = undefined; return }
    const revision = source.identityRevision()
    const updated = this.updated
    const current = await source.cached()
    if (source !== this.source() || revision !== source.identityRevision()) throw new AssistantError('ASSISTANT_CHANGED')
    if (updated !== this.updated) return
    const live = this.live
    this.account = live?.balanceFreshness === 'current' && ownerOf(live) === ownerOf(current) && live.balance === current.balance
      ? { ...current, balanceFreshness: 'current' } : current
  }

  async panel(): Promise<{ choices: AssistantChoice[]; connected: boolean; collaboration: boolean }> {
    await this.refresh()
    const choices = this.account ? assistantChoices(this.account) : []
    return { connected: this.account?.status === 'signedIn', collaboration: this.enabled,
      choices: choices.map(({ provider, groupId, ...choice }) => ({ ...choice, approved: choice.id === this.prefs[choice.engine] })) }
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
    if (!source || !snapshot?.gatewayBaseUrl || !this.prefs[engine]) throw new AssistantError('ASSISTANT_AUTH')
    if (snapshot.balanceFreshness === 'current' && snapshot.balance !== undefined && snapshot.balance <= 0) throw new AssistantError('ASSISTANT_BALANCE')
    const choices = assistantChoices(snapshot)
    const row = choices.find(item => item.id === this.prefs[engine] && item.engine === engine)
    if (!row || requested && (requested.provider !== row.provider || requested.model !== row.model)) throw new AssistantError('ASSISTANT_CHANGED')
    return { owner: ownerOf(snapshot), gateway: snapshot.gatewayBaseUrl, groupId: row.groupId, grant: row.id,
      routeId: row.routeId, legacyGrants: new Set(choices.filter(choice => choice.routeId === row.routeId).map(choice => choice.id)),
      provider: row.provider, model: row.model, revision: source.identityRevision() }
  }

  /** Refuse credentials obtained while the account, authorization or subscription changed. */
  check(engine: AssistantEngine, consent: AuthorizedRoute, delegated: boolean): void {
    if (delegated && !this.enabled) throw new AssistantError('ASSISTANT_DISABLED')
    if (consent.revision !== this.source()?.identityRevision() || consent.grant !== this.prefs[engine] ||
      !this.account || !assistantChoices(this.account).some(item => item.id === consent.grant)) throw new AssistantError('ASSISTANT_CHANGED')
  }
}

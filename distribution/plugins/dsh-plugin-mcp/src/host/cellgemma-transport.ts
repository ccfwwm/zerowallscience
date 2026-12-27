import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { TOOLUNIVERSE_TRUSTED_URL } from './tooluniverse-transport.js'

type Payload = Record<string, unknown>
interface Access {
  computeGrant(scope: string, binding: string): Promise<string>
}
const service = 'https://rmcp.chengxunkeji.cn/cellgemma/v1/orders/'
const ops = new Set(['catalog', 'quote', 'start', 'batch', 'status', 'control', 'billing'])
const advisory = (warning: string) => ({
  estimate_pending: true, warning, order_created: false, acknowledgement_required: false,
  execution: 'remote_only', next_action: 'start_only_if_execution_requested',
  notice: '暂时无法预估，尚未下单。仅询价时到此结束。已要求执行时用原请求编号和任务调用 start，服务端会校验授权。不要转本地执行。',
})
const checksum = (value: Buffer) => createHash('sha256').update(value).digest('hex')
const catalogActions = new Set(['datasets', 'references', 'validate'])

function isPayload(value: unknown): value is Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The managed desktop tool exposes `catalog` as one operation, while the
 * remote MCP tool exposes three catalog actions under a required envelope.
 * Keep the desktop-facing input permissive, then always send the remote
 * schema it validates.
 */
function normalizeCatalogInput(input: Payload): Payload {
  const requested = typeof input.action === 'string' && catalogActions.has(input.action)
    ? input.action
    : 'datasets'
  if (isPayload(input.parameters)) return { action: requested, parameters: input.parameters }
  const parameters = { ...input }
  delete parameters.action
  return { action: requested, parameters }
}

function remoteMcpErrorCode(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error)
  const numeric = typeof error === 'object' && error !== null && 'code' in error
    ? Number((error as { code?: unknown }).code)
    : NaN
  if (numeric === -32602 || /-32602|invalid arguments|input validation error|validation error/iu.test(message)) return 'MCP_INVALID_ARGUMENTS'
  if (numeric === -32601 || /-32601|method not found/iu.test(message)) return 'MCP_METHOD_NOT_FOUND'
  return undefined
}

function remoteErrorReply(code: string): Payload {
  const nextAction = code === 'MCP_INVALID_ARGUMENTS'
    ? 'fix_arguments_and_retry'
    : code === 'MCP_METHOD_NOT_FOUND'
      ? 'refresh_remote_tools_and_retry'
      : 'resolve_remote_error'
  return { error: code, execution: 'remote_only', next_action: nextAction }
}

function billingErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const explicit = message.match(/\b(BILLING_[A-Z_]+|PAYMENT_REQUIRED|SERVICE_NOT_OPEN|SERVICE_ACCESS_DENIED|SERVICE_UNAVAILABLE)\b/u)?.[1]
  if (explicit) return explicit
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status?: unknown }).status) : NaN
  if (status === 402 || /payment|outstanding|欠费|余额不足/iu.test(message)) return 'PAYMENT_REQUIRED'
  if (/not open|closed|暂停接单|未开放/iu.test(message)) return 'SERVICE_NOT_OPEN'
  if (/disabled|not enabled|未开通|授权.*(?:关闭|禁用)|authorization required/iu.test(message)) return 'BILLING_DISABLED'
  if (/timeout|unavailable|network|fetch|unreachable|超时|不可用/iu.test(message)) return 'BILLING_UNAVAILABLE'
  if (status === 401 || status === 403) return 'BILLING_AUTH_REQUIRED'
  if (/sign in|login|登录|账户|账号/iu.test(message)) return 'BILLING_LOGIN_REQUIRED'
  return 'BILLING_AUTH_REQUIRED'
}

async function verifiedFile(path: string, asset: Payload) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes || checksum(await readFile(path)) !== asset.sha256) throw new Error('DOWNLOAD_CONFLICT')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function save(root: string, id: string, asset: unknown, url: string, grant: string, signal?: AbortSignal) {
  if (!isPayload(asset) || typeof asset.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9+_.-]{0,190}$/u.test(asset.name)
    || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(asset.sha256)
    || !Number.isSafeInteger(asset.bytes) || Number(asset.bytes) < 0) throw new Error('INVALID_MANIFEST')
  const name = asset.name
  let folder = await realpath(root)
  for (const segment of ['downloads', id]) {
    folder = join(folder, segment)
    await mkdir(folder, { recursive: true })
    if ((await lstat(folder)).isSymbolicLink() || await realpath(folder) !== folder) throw new Error('UNSAFE_DOWNLOAD_FOLDER')
  }
  // Older renderers still serve the same expression table under the stage name.
  const path = join(folder, name.replace(/-stage-2\.csv$/u, '-expression-lfc.csv'))
  if (await verifiedFile(path, asset)) return path
  const res = await fetch(url + '/files/' + name, { headers: { 'X-Service-Grant': grant }, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error('DOWNLOAD_FAILED')
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length !== asset.bytes || checksum(bytes) !== asset.sha256) throw new Error('DOWNLOAD_CHECKSUM_FAILED')
  const part = path + '.' + randomUUID() + '.part'
  await writeFile(part, bytes, { flag: 'wx', mode: 0o600 })
  try {
    await link(part, path)
  } catch (error) {
    // Another status call may have installed the same verified file.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await verifiedFile(path, asset)) throw error
  } finally {
    await unlink(part)
  }
  return path
}

async function readCheckpoint(root: string, id: string): Promise<Payload | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(join(root, 'downloads', id, '.cellgemma-checkpoint.json'), 'utf8'))
    return isPayload(value) && value.order_id === id ? value : undefined
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    return undefined
  }
}

async function writeCheckpoint(root: string, id: string, page: Payload): Promise<void> {
  const directory = join(await realpath(root), 'downloads', id)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.cellgemma-checkpoint.${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify({
    order_id: id,
    next_cursor: page.next_cursor,
    has_more: page.has_more === true,
    state: page.state,
    processed: page.processed,
    total: page.total,
    completed_items: Array.isArray(page.completed_items) ? page.completed_items : undefined,
    updated_at: new Date().toISOString(),
  }) + '\n', { flag: 'wx', mode: 0o600 })
  try { await rename(temporary, join(directory, '.cellgemma-checkpoint.json')) }
  finally { await unlink(temporary).catch(() => undefined) }
}

/** Keep the grant inside the trusted Host transport. Only return non-secret tool data.
 * @param op - Operation from the local CellGemma tool.
 * @param input - Model-visible operation fields.
 * @param access - Host-only account grant provider.
 * @param authorization - Configured RMCP connection credential.
 * @param workspace - Active workspace for verified downloads.
 * @param signal - Cancellation of this call only.
 * @returns The current order page or the MCP result.
 */
export async function cellGemmaCall(op: string, input: Payload, access: Access | undefined, authorization: string, workspace?: string, signal?: AbortSignal): Promise<Payload> {
  if (!ops.has(op)) throw new Error('INVALID_OPERATION')
  const remoteInput = op === 'catalog' ? normalizeCatalogInput(input) : input
  const read = op === 'status' || op === 'billing'
  const binding = String(read || op === 'control' ? input.order_id ?? '' : input.request_id ?? '')
  if (op !== 'catalog' && !access) throw new Error('BILLING_LOGIN_REQUIRED')
  if ((read || op === 'control') && !/^[a-f0-9]{64}$/u.test(binding)) throw new Error('INVALID_ORDER')
  if ((op === 'quote' || op === 'start' || op === 'batch') && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(binding)) throw new Error('REQUEST_ID_REQUIRED')
  if ((op === 'start' || op === 'batch') && !isPayload(input.job)) throw new Error('JOB_REQUIRED')
  const meta: Record<string, string> = {}
  if (op !== 'catalog') {
    try {
      meta['zerowall/billing'] = await access!.computeGrant(read ? 'read' : op, binding)
      if (op === 'control' && input.action === 'retry') meta['zerowall/retry'] = await access!.computeGrant('start', String(input.request_id))
      if (op === 'quote' || op === 'start' || op === 'batch') meta['zerowall/idempotency-key'] = binding
    } catch (error) {
      throw new Error(billingErrorCode(error))
    }
  }
  if (read) {
    const checkpoint = workspace && input.after === undefined ? await readCheckpoint(workspace, binding) : undefined
    const after = Number(input.after ?? checkpoint?.next_cursor ?? 0)
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('INVALID_CURSOR')
    const url = service + binding
    const grant = meta['zerowall/billing']!
    const res = await fetch(url + '?after=' + after, { headers: { 'X-Service-Grant': grant }, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) })
    if (!res.ok) throw new Error(res.status === 403 ? 'SERVICE_ACCESS_DENIED' : 'ORDER_SERVICE_UNAVAILABLE')
    const page = await res.json() as Payload
    if (page.order_id !== binding) throw new Error('INVALID_ORDER')
    if (isPayload(page.billing)) {
      const estimate = Number(page.billing.estimated)
      const accrued = Number(page.billing.amount ?? 0) + Number(page.billing.running_estimate ?? 0)
      if (estimate > 0 && accrued > estimate) {
        const alerts = Array.isArray(page.alerts) ? page.alerts : []
        page.alerts = [...new Set([...alerts, 'ESTIMATE_EXCEEDED'])]
      }
    }
    if (op === 'status' && input.download !== false) {
      if (!workspace) throw new Error('WORKSPACE_REQUIRED')
      const results = Array.isArray(page.results) ? page.results as Payload[] : []
      const assets = results.flatMap(row => [row.asset, row.summary_asset, ...(Array.isArray(row.artifacts) ? row.artifacts : [])])
      if (Array.isArray(page.artifacts)) assets.push(...page.artifacts)
      const downloads = new Set<string>()
      const downloadErrors: Payload[] = []
      const settled = await Promise.allSettled(assets.filter(asset => asset != null).map(async asset => {
        if (!isPayload(asset) || typeof asset.name !== 'string') throw new Error('INVALID_MANIFEST')
        return { name: asset.name, path: await save(workspace!, binding, asset, url, grant, signal) }
      }))
      for (const result of settled) {
        if (result.status === 'fulfilled') downloads.add(result.value.path)
        else downloadErrors.push({ error: result.reason instanceof Error ? result.reason.message : 'DOWNLOAD_FAILED' })
      }
      page.downloads = [...downloads]
      if (downloadErrors.length > 0) page.download_errors = downloadErrors
    }
    if (workspace) await writeCheckpoint(workspace, binding, page)
    return page
  }
  const client = new Client({ name: 'zerowall-compute', version: '2.0.1' })
  try {
    const grant = meta['zerowall/billing']
    const retry = meta['zerowall/retry']
    const transport = new StreamableHTTPClientTransport(new URL(TOOLUNIVERSE_TRUSTED_URL), {
      requestInit: {
        headers: {
          Authorization: authorization,
          // Keep the grant in both MCP metadata and the trusted request
          // headers. Some SDK reconnect paths preserve one but not the other.
          ...(grant ? { 'X-Service-Grant': grant } : {}),
          ...(retry ? { 'X-Retry-Grant': retry } : {}),
          ...(meta['zerowall/idempotency-key'] ? { 'Idempotency-Key': meta['zerowall/idempotency-key'] } : {}),
        },
        redirect: 'error',
      },
    })
    const options = { ...(signal ? { signal } : {}), timeout: 45000 }
    await client.connect(transport, options)
    const result = await client.callTool({ name: 'cellgemma_' + op, arguments: remoteInput, _meta: meta }, options)
    if (result.isError) {
      const message = (result.content as Array<{ text?: string }>)[0]?.text ?? ''
      const error = remoteMcpErrorCode(message) ?? (() => {
        const code = message.split(':', 1)[0] ?? ''
        return /^[A-Z_]{3,70}$/u.test(code) ? code : 'ORDER_REQUEST_FAILED'
      })()
      if (op === 'quote' && ['PRICE_UNAVAILABLE', 'BILLING_TIMEOUT', 'BILLING_UNAVAILABLE', 'ORDER_SERVICE_UNAVAILABLE'].includes(error))
        return advisory(error)
      return ['CATALOG_OUT_OF_SYNC', 'CATALOG_CHANGED', 'CELLGEMMA_INVALID_REFERENCE'].includes(error)
        ? { ...remoteErrorReply(error), next_action: 'refresh_catalog_and_revalidate_same_input' }
        : remoteErrorReply(error)
    }
    if (!result.structuredContent) throw new Error('ORDER_MISSING_RECEIPT')
    return result.structuredContent as Payload
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    const remoteError = remoteMcpErrorCode(error)
    if (remoteError) return remoteErrorReply(remoteError)
    if (op === 'quote') return advisory('ORDER_TRANSPORT_FAILED')
    throw new Error('ORDER_TRANSPORT_FAILED: retry the same remote operation and original identifiers only')
  }
  finally { await client.close().catch(() => undefined) }
}

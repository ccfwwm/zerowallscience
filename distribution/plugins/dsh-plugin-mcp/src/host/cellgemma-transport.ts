import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { TOOLUNIVERSE_TRUSTED_URL } from './tooluniverse-transport.js'

type Payload = Record<string, unknown>
interface Access {
  computeGrant(scope: string, binding: string): Promise<string>
}
const service = 'https://rmcp.chengxunkeji.cn/cellgemma/v1/orders/'
const ops = new Set(['catalog', 'quote', 'start', 'status', 'control', 'billing'])
const advisory = (warning: string) => ({
  estimate_pending: true, warning, order_created: false, acknowledgement_required: false,
  execution: 'remote_only', next_action: 'start_only_if_execution_requested',
  notice: '暂时无法预估，尚未下单。仅询价时到此结束。已要求执行时用原请求编号和任务调用 start，服务端会校验授权。不要转本地执行。',
})
const checksum = (value: Buffer) => createHash('sha256').update(value).digest('hex')

async function save(root: string, id: string, asset: Payload, url: string, grant: string, signal?: AbortSignal) {
  const name = String(asset.name)
  if (!/^[A-Za-z0-9][A-Za-z0-9+_.-]{0,190}$/u.test(name) || !/^[a-f0-9]{64}$/u.test(String(asset.sha256))) throw new Error('INVALID_MANIFEST')
  let folder = await realpath(root)
  for (const segment of ['downloads', id]) {
    folder = join(folder, segment)
    await mkdir(folder, { recursive: true })
    if ((await lstat(folder)).isSymbolicLink() || await realpath(folder) !== folder) throw new Error('UNSAFE_DOWNLOAD_FOLDER')
  }
  const path = join(folder, name)
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes || checksum(await readFile(path)) !== asset.sha256) throw new Error('DOWNLOAD_CONFLICT')
    return path
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const res = await fetch(url + '/files/' + name, { headers: { 'X-Service-Grant': grant }, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error('DOWNLOAD_FAILED')
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length !== asset.bytes || checksum(bytes) !== asset.sha256) throw new Error('DOWNLOAD_CHECKSUM_FAILED')
  const part = path + '.' + randomUUID() + '.part'
  await writeFile(part, bytes, { flag: 'wx', mode: 0o600 })
  try { await link(part, path) } finally { await unlink(part) }
  return path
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
  const read = op === 'status' || op === 'billing'
  const binding = String(read || op === 'control' ? input.order_id ?? '' : input.request_id ?? '')
  if (op !== 'catalog' && !access) throw new Error('BILLING_LOGIN_REQUIRED')
  if ((read || op === 'control') && !/^[a-f0-9]{64}$/u.test(binding)) throw new Error('INVALID_ORDER')
  if ((op === 'quote' || op === 'start') && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(binding)) throw new Error('REQUEST_ID_REQUIRED')
  const meta: Record<string, string> = {}
  if (op !== 'catalog') {
    try {
      meta['zerowall/billing'] = await access!.computeGrant(read ? 'read' : op, binding)
      if (op === 'control' && input.action === 'retry') meta['zerowall/retry'] = await access!.computeGrant('start', String(input.request_id))
    } catch { throw new Error('BILLING_AUTH_REQUIRED') }
  }
  if (read) {
    const after = Number(input.after ?? 0)
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('INVALID_CURSOR')
    const url = service + binding
    const grant = meta['zerowall/billing']!
    const res = await fetch(url + '?after=' + after, { headers: { 'X-Service-Grant': grant }, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) })
    if (!res.ok) throw new Error(res.status === 403 ? 'SERVICE_ACCESS_DENIED' : 'ORDER_SERVICE_UNAVAILABLE')
    const page = await res.json() as Payload
    if (page.order_id !== binding) throw new Error('INVALID_ORDER')
    if (op === 'status' && input.download !== false) {
      if (!workspace) throw new Error('WORKSPACE_REQUIRED')
      const results = Array.isArray(page.results) ? page.results as Payload[] : []
      const assets = [...results.map(row => row.asset).filter(Boolean), ...(Array.isArray(page.artifacts) ? page.artifacts : [])] as Payload[]
      const downloads: string[] = []
      for (const asset of assets) downloads.push(await save(workspace, binding, asset, url, grant, signal))
      page.downloads = downloads
    }
    return page
  }
  const client = new Client({ name: 'zerowall-compute', version: '2.0.1' })
  try {
    const transport = new StreamableHTTPClientTransport(new URL(TOOLUNIVERSE_TRUSTED_URL), { requestInit: { headers: { Authorization: authorization }, redirect: 'error' } })
    const options = { ...(signal ? { signal } : {}), timeout: 45000 }
    await client.connect(transport, options)
    const result = await client.callTool({ name: 'cellgemma_' + op, arguments: input, _meta: meta }, options)
    if (result.isError) {
      const message = (result.content as Array<{ text?: string }>)[0]?.text ?? ''
      const code = message.split(':', 1)[0] ?? ''
      const error = /^[A-Z_]{3,70}$/u.test(code) ? code : 'ORDER_REQUEST_FAILED'
      if (op === 'quote' && ['PRICE_UNAVAILABLE', 'BILLING_TIMEOUT', 'BILLING_UNAVAILABLE', 'ORDER_SERVICE_UNAVAILABLE'].includes(error))
        return advisory(error)
      return { error, execution: 'remote_only', next_action:
        ['CATALOG_OUT_OF_SYNC', 'CATALOG_CHANGED', 'CELLGEMMA_INVALID_REFERENCE'].includes(error)
          ? 'refresh_catalog_and_revalidate_same_input' : 'resolve_remote_error' }
    }
    if (!result.structuredContent) throw new Error('ORDER_MISSING_RECEIPT')
    return result.structuredContent as Payload
  } catch {
    if (signal?.aborted) throw signal.reason
    if (op === 'quote') return advisory('ORDER_TRANSPORT_FAILED')
    throw new Error('ORDER_TRANSPORT_FAILED: retry the same remote operation and original identifiers only')
  }
  finally { await client.close().catch(() => undefined) }
}

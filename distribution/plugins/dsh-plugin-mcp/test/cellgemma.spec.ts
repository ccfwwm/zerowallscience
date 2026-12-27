import { expect, it, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/client'
import { cellGemmaCall } from '../src/host/cellgemma-transport.js'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
it('reads only from the managed service and verifies files before returning the next cursor', async () => {
  const root = await mkdtemp(join(tmpdir(),'zw-order-'))
  const id = 'a'.repeat(64)
  const grant = 'b'.repeat(64)
  const asset = { name:'item.json',bytes:2,sha256:createHash('sha256').update('{}').digest('hex') }
  const access = { computeGrant: vi.fn(async () => grant) }
  let downloads = 0
  const request = vi.fn(async (url:string, options:RequestInit) => {
    expect(options.redirect).toBe('error')
    expect(url.startsWith('https://rmcp.chengxunkeji.cn/cellgemma/v1/orders/' + id)).toBe(true)
    expect(url).not.toContain(grant)
    expect(options.headers).toEqual({'X-Service-Grant':grant})
    if(url.endsWith('.json')){downloads++;return new Response('{}')}
    return Response.json({order_id:id,results:[{asset}],next_cursor:1,service_url:'https://invalid.example/'})
  })
  vi.stubGlobal('fetch',request)
  try {
    for(let i=0;i<2;i++) {
      const result = await cellGemmaCall('status',{order_id:id},access,'opaque',root)
      expect(JSON.stringify(result)).not.toContain(grant)
      expect(result.next_cursor).toBe(1)
    }
    expect(downloads).toBe(1)
    expect(await readFile(join(root,'downloads',id,asset.name),'utf8')).toBe('{}')
    expect(access.computeGrant).toHaveBeenCalledWith('read',id)
    vi.stubGlobal('fetch',async()=>new Response('',{status:403}))
    await expect(cellGemmaCall('status',{order_id:id},{computeGrant:async()=>'other'},'opaque',root)).rejects.toThrow('SERVICE_ACCESS_DENIED')
  } finally { await rm(root,{recursive:true,force:true}) }
})
it('downloads per-gene summaries and plots on the first page and reports overrun independently of payment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zw-gene-'))
  const resolvedRoot = await realpath(root)
  const id = 'c'.repeat(64)
  const access = { computeGrant: vi.fn(async () => 'd'.repeat(64)) }
  const files = ['EIF2S1-raw.json', 'EIF2S1-marker-summary.json', 'EIF2S1-stage-2.csv', 'EIF2S1-lfc-ranking.png']
  const manifests = files.map(name => ({ name, bytes: name.length, sha256: createHash('sha256').update(name).digest('hex') }))
  const page = {
    order_id: id, next_cursor: 1, state: 'active', processed: 1, total: 2,
    results: [{ asset: manifests[0], summary_asset: manifests[1], artifacts: manifests.slice(2) }],
    artifacts: [manifests[2]], alerts: ['ORDER_ALERT'],
    billing: { estimated: 0.1615, amount: 0, running_estimate: '31.35224327', paid: 0 },
  }
  const request = vi.fn(async (url: string) => url.includes('/files/') ? new Response(url.split('/').at(-1)) : Response.json(page))
  vi.stubGlobal('fetch', request)
  try {
    const status = () => cellGemmaCall('status', { order_id: id }, access, 'opaque', root)
    const pages = await Promise.all([status(), status()])
    for (const result of pages) {
      const localNames = ['EIF2S1-raw.json', 'EIF2S1-marker-summary.json', 'EIF2S1-expression-lfc.csv', 'EIF2S1-lfc-ranking.png']
      expect(result.downloads).toEqual(localNames.map(name => join(resolvedRoot, 'downloads', id, name)))
      expect(result.alerts).toEqual(['ORDER_ALERT', 'ESTIMATE_EXCEEDED'])
      expect(result.billing).toEqual(page.billing)
    }
    const csv = join(resolvedRoot, 'downloads', id, 'EIF2S1-expression-lfc.csv')
    expect(await readFile(csv, 'utf8')).toBe('EIF2S1-stage-2.csv')
    request.mockClear()
    await status()
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[0]).toContain('?after=1')
    expect(access.computeGrant.mock.calls).toEqual(Array(3).fill(['read', id]))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects missing accounts and invalid order ids before any remote call',async()=>{
  await expect(cellGemmaCall('start',{request_id:'work'},undefined,'opaque')).rejects.toThrow('LOGIN_REQUIRED')
  await expect(cellGemmaCall('status',{order_id:'../foo'},{computeGrant:async()=>''},'opaque')).rejects.toThrow('INVALID_ORDER')
})

it('treats a missing quote as advisory and never starts work or retries a cancelled request',async()=>{
  const account={computeGrant:vi.fn(async()=> 'b'.repeat(64))}
  const connect=vi.spyOn(Client.prototype,'connect').mockRejectedValue(new Error('timeout'))
  const args={request_id:'fixture',job:{}}
  const r=await cellGemmaCall('quote',args,account,'opaque')
  expect(r).toMatchObject({estimate_pending:true,execution:'remote_only',acknowledgement_required:false,order_created:false})
  expect(r.estimated).toBeUndefined()
  expect(account.computeGrant.mock.calls).toEqual([['quote','fixture']])
  expect(connect).toHaveBeenCalledTimes(1)
  await expect(cellGemmaCall('start',{...args,confirm:true},account,'opaque')).rejects.toThrow('ORDER_TRANSPORT_FAILED')
  const abort = new AbortController()
  abort.abort(new Error('cancelled'))
  await expect(cellGemmaCall('quote',args,account,'opaque',undefined,abort.signal)).rejects.toThrow('cancelled')
})

it('preserves validation and account errors without copying raw server error text',async()=>{
  const account={computeGrant:async()=> 'b'.repeat(64)}
  vi.spyOn(Client.prototype,'connect').mockResolvedValue(undefined)
  const call=vi.spyOn(Client.prototype,'callTool')
  for(const code of ['CELLGEMMA_INVALID_REFERENCE','SERVICE_ACCESS_DENIED','CATALOG_OUT_OF_SYNC','PAYMENT_REQUIRED']){
    call.mockResolvedValueOnce({isError:true,content:[{type:'text',text:code+': confidential'}]})
    const reply=await cellGemmaCall('quote',{request_id:'fixture',job:{}},account,'opaque')
    expect(reply.error).toBe(code)
    expect(reply.estimate_pending).toBeUndefined()
    expect(JSON.stringify(reply)).not.toContain('confidential')
  }
})

it('adapts the managed catalog operation to the remote action envelope', async () => {
  vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  const call = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
    structuredContent: { datasets: [] },
  } as never)

  await cellGemmaCall('catalog', {}, undefined, 'opaque')
  expect(call.mock.calls[0][0]).toMatchObject({
    name: 'cellgemma_catalog',
    arguments: { action: 'datasets', parameters: {} },
  })

  await cellGemmaCall('catalog', { action: 'references', dataset: 'hepg2' }, undefined, 'opaque')
  expect(call.mock.calls[1][0]).toMatchObject({
    arguments: { action: 'references', parameters: { dataset: 'hepg2' } },
  })

  await cellGemmaCall('catalog', { action: 'validate', parameters: { dataset: 'hepg2', cell_line: 'HepG2' } }, undefined, 'opaque')
  expect(call.mock.calls[2][0]).toMatchObject({
    arguments: { action: 'validate', parameters: { dataset: 'hepg2', cell_line: 'HepG2' } },
  })
})

it('keeps remote MCP validation failures actionable', async () => {
  vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  const call = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
    isError: true,
    content: [{ type: 'text', text: 'MCP error -32602: Input validation error' }],
  } as never)
  const reply = await cellGemmaCall('catalog', {}, undefined, 'opaque')
  expect(reply).toMatchObject({ error: 'MCP_INVALID_ARGUMENTS', next_action: 'fix_arguments_and_retry' })

  call.mockRejectedValueOnce(Object.assign(new Error('Input validation error'), { code: -32602 }))
  const thrownReply = await cellGemmaCall('catalog', {}, undefined, 'opaque')
  expect(thrownReply).toMatchObject({ error: 'MCP_INVALID_ARGUMENTS', next_action: 'fix_arguments_and_retry' })
})

it('submits batch jobs with the original request id as an idempotency key', async () => {
  vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  const call = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
    structuredContent: { order_id: 'e'.repeat(64), state: 'queued' },
  } as never)
  const account = { computeGrant: vi.fn(async () => 'f'.repeat(64)) }
  const result = await cellGemmaCall('batch', {
    request_id: 'batch-hepg2-1',
    job: { plan: [{ gene: 'MYC' }, { gene: 'TP53' }] },
  }, account, 'opaque')
  expect(result).toMatchObject({ state: 'queued' })
  expect(call).toHaveBeenCalledWith(expect.objectContaining({
    name: 'cellgemma_batch',
    arguments: { request_id: 'batch-hepg2-1', job: { plan: [{ gene: 'MYC' }, { gene: 'TP53' }] } },
    _meta: expect.objectContaining({ 'zerowall/idempotency-key': 'batch-hepg2-1' }),
  }), expect.anything())
  expect(account.computeGrant).toHaveBeenCalledWith('batch', 'batch-hepg2-1')
})

import { expect, it, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cellGemmaCall } from '../src/host/cellgemma-transport.js'

afterEach(() => vi.unstubAllGlobals())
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
it('rejects missing accounts and invalid order ids before any remote call',async()=>{
  await expect(cellGemmaCall('start',{request_id:'work'},undefined,'opaque')).rejects.toThrow('LOGIN_REQUIRED')
  await expect(cellGemmaCall('status',{order_id:'../foo'},{computeGrant:async()=>''},'opaque')).rejects.toThrow('INVALID_ORDER')
})

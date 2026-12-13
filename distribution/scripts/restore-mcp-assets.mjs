/** Restore the unchanged, published MCP database adapters omitted by the workspace lib/ ignore rule. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extract } from 'tar'

const cache = await mkdtemp(join(tmpdir(), 'zerowall-adapters-'))
const output = fileURLToPath(new URL('../plugins/dsh-plugin-mcp/resources/bio-tools/', import.meta.url))
const digest = 'B5tSf9BoZi1GuTl9Tl+92K/buMT11ZgMpN59TBHZnV4E+PyF/tpzzuliCZ4nW6/Rt6zqj0/ffsOABKF4iiGd7g=='
try {
  const response = await fetch('https://registry.npmjs.org/@zerowall/dsh-plugin-mcp/-/dsh-plugin-mcp-0.1.4.tgz',
    { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error('Cannot read the published MCP resources. HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha512').update(bytes).digest('base64') !== digest) throw new Error('MCP resource checksum mismatch')
  const file = join(cache, 'resources.tgz')
  await writeFile(file, bytes)
  const entries = new Set()
  await extract({
    cwd: output, file, strict: true, strip: 3,
    filter(path, entry) {
      if (!path.startsWith('package/resources/bio-tools/lib/')) return false
      if (entry.type !== 'File' || !/\.(py|json)$/u.test(path) || entries.has(path)) throw new Error('Invalid MCP resource ' + path)
      entries.add(path)
      return true
    },
  })
  if (entries.size !== 344 || !(await readFile(join(output, 'lib/mcp_bio/server.py'))).length) {
    throw new Error('Incomplete MCP adapter set')
  }
} finally {
  await rm(cache, { recursive: true, force: true })
}

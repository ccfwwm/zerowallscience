import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { catalogIcons } from './release-packages.mjs'

test('the catalog uploads each verified relative icon once and refuses invalid paths or changed bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-icons-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const icon = 'icons/ba7816bf8f01cfea.png'
  await mkdir(join(root, 'market/icons'), { recursive: true })
  const path = join(root, 'market', icon)
  await writeFile(path, 'abc')
  assert.deepEqual(await catalogIcons(root, [{}, { icon }, { icon }]), new Map([[icon, Buffer.from('abc')]]))
  await assert.rejects(catalogIcons(root, [{ icon: '../' + icon }]), /Invalid catalog icon path/)
  await writeFile(path, 'edited')
  await assert.rejects(catalogIcons(root, [{ icon }]), /digest mismatch/)
})

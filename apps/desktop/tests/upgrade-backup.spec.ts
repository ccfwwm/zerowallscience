/** Upgrade backups preserve committed WAL rows, encrypted bytes and the original configuration. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { backupBeforeUpgrade } from '../src/upgrade-backup.ts'

it('keeps committed WAL data and the first profile after a second launch', async () => {
  const root = await mkdtemp(join(tmpdir(), '科研 升级-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'custom home')
  const dir = join(home, 'sessions/.segments')
  await mkdir(dir, { recursive: true })
  await mkdir(join(root, 'credentials'))
  await writeFile(join(root, 'credentials/vault-v9.json'), 'ciphertext')
  await writeFile(join(home, 'cordis.patch.yml'), 'original')
  const db = new DatabaseSync(join(dir, 'sessions.sqlite'))
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE test (id); INSERT INTO test VALUES (42)')
    const saved = await backupBeforeUpgrade(home, root)
    await writeFile(join(home, 'cordis.patch.yml'), 'new')
    expect(await backupBeforeUpgrade(home, root)).toBe(saved)
    expect(await readFile(join(saved, 'home/cordis.patch.yml'), 'utf8')).toBe('original')
    expect(await readFile(join(saved, 'desktop/credentials/vault-v9.json'), 'utf8')).toBe('ciphertext')
    const copy = new DatabaseSync(join(saved, 'home/sessions/.segments/sessions.sqlite'), { readOnly: true })
    try { expect(copy.prepare('SELECT * FROM test').get()).toEqual({ id: 42 }) } finally { copy.close() }
  } finally { db.close() }
})

it('never commits an incomplete snapshot and retries after a file error', async () => {
  const home = await mkdtemp(join(tmpdir(), 'failed-upgrade-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'cordis.patch.yml'))
  await expect(backupBeforeUpgrade(home, home)).rejects.toThrow('regular file')
  await expect(readFile(join(home, '.migration/before-9.2/complete.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await rm(join(home, 'cordis.patch.yml'), { recursive: true })
  await expect(backupBeforeUpgrade(home, home)).resolves.toBe(join(home, '.migration/before-9.2'))
})

/** One pre-Host recovery snapshot of settings and live SQLite databases for the 9.2 migration. */
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'

async function exists(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path)
    if (!entry.isFile()) throw new Error(`Expected a regular file for upgrade backup: ${path}`)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Save the original files once. An interrupted staging directory never counts as a completed migration.
 * @param home - Active Harness home, including a custom DSH_HOME.
 * @param userData - Electron settings and encrypted credential root.
 * @returns The private directory containing the recovery snapshot.
 */
export async function backupBeforeUpgrade(home: string, userData: string): Promise<string> {
  const root = join(home, '.migration')
  const destination = join(root, 'before-9.2')
  if (await exists(join(destination, 'complete.json'))) return destination
  await mkdir(root, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(root, 'preparing-9.2-'))
  const files: string[] = []
  const save = async (base: string, name: string, sqlite = false): Promise<void> => {
    const source = join(base, name)
    if (!await exists(source)) return
    const relative = join(base === home ? 'home' : 'desktop', name)
    const target = join(stage, relative)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    if (sqlite) {
      const db = new DatabaseSync(source, { readOnly: true })
      try { await backup(db, target) } finally { db.close() }
    } else await copyFile(source, target)
    await chmod(target, 0o600)
    files.push(relative)
  }
  for (const file of ['desktop/settings.json', 'credentials/vault-v9.json']) await save(userData, file)
  for (const file of ['cordis.patch.yml', 'profiles/desktop/package.json', 'profiles/desktop/cordis.patch.yml',
    'profiles/desktop/pnpm-lock.yaml']) await save(home, file)
  for (const file of ['sessions/.segments/sessions.sqlite', 'zerowall/research.sqlite']) await save(home, file, true)
  await writeFile(join(stage, 'complete.json'), JSON.stringify({ schema: 1, files }) + '\n', { flush: true, mode: 0o600 })
  await rename(stage, destination)
  return destination
}

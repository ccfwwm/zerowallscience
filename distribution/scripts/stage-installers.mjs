/** Store only manually downloadable installers. No channel metadata or promotion credentials are used. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'
import { verifyPluginInventory } from './desktop-inventory.mjs'

const formats = { 'mac-arm64': 'dmg', 'mac-x64': 'dmg', 'win-x64': 'exe', 'linux-x64': 'AppImage' }
const json = async path => JSON.parse(await readFile(path, 'utf8'))

/**
 * Verify all four build records and digests before allowing the first immutable write.
 * @param {object} inputs - Build identity, pinned packages, release directory and destination.
 * @returns {Promise<string>} Verified public checksum URL.
 */
export async function stageInstallers({ commit, version, dsh, host, directory, store }) {
  if (!/^9\.\d+\.\d+$/u.test(version) || !/^[a-f0-9]{40}$/u.test(commit)
    || store.base !== 'https://zerowall.chengxunkeji.cn') throw new Error('Unexpected candidate destination or revision')
  const prefix = 'candidates/' + version + '/' + commit + '/'
  let checksums = ''
  const assets = []
  for (const [target, extension] of Object.entries(formats)) {
    const info = await json(join(directory, target + '.json'))
    if (info.target !== target || info.version !== version || info.commit !== commit || info.dsh !== dsh
      || info.preview !== false || !Number.isInteger(info.hostProtocol) || !/^\d+$/u.test(info.abi)
      || target.startsWith('mac-') && (info.dirty !== false || info.notarized !== true || info.teamId !== 'RW4KSAZTM7')) {
      throw new Error('Invalid build record for ' + target)
    }
    verifyPluginInventory(Object.entries(info.plugins).filter(([name]) => name.startsWith('@zerowall/'))
      .map(([name, version]) => ({ name, version })), host)
    const name = 'zerowall-science-' + version + '-' + target + '.' + extension
    const path = join(directory, name)
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(path)) { hash.update(chunk); bytes += chunk.length }
    if (!bytes) throw new Error('Empty installer for ' + target)
    checksums += hash.digest('hex') + '  ' + name + '\n'
    assets.push({ key: prefix + name, path })
  }
  const path = join(directory, 'SHA256SUMS')
  await writeFile(path, checksums)
  assets.push({ key: prefix + 'SHA256SUMS', path })
  for (const asset of assets) {
    const existing = await store.upload(asset, false)
    if (!existing?.sha256) await store.verify(asset)
  }
  return store.base + '/' + prefix + 'SHA256SUMS'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = await json('apps/desktop/package.json')
  const env = process.env
  if (env.GITHUB_REPOSITORY !== 'ccfwwm/zerowallscience' || !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
    || env.GITHUB_REF !== 'refs/heads/main') throw new Error('Candidate staging requires main')
  const url = await stageInstallers({ commit: env.BUILD_COMMIT, version, host: await json('apps/desktop-host/package.json'),
    dsh: (await json('package.json')).version, directory: '.artifacts/release', store: await openQiniuStore(env) })
  console.log('Verified candidate checksums', url)
}

/** Validate the release inventory before the first publication write. */
import { dump, load } from 'js-yaml'
import { resolveZeroWallReleaseConfig } from '../../apps/desktop/scripts/zerowall-release-config.mjs'

/** Match every archive to exactly one pinned plugin in the packaged desktop host. */
export function verifyPluginInventory(archives, host) {
  const pins = new Map(Object.entries({ ...host.dependencies, ...host.optionalDependencies })
    .filter(([name]) => name.startsWith('@zerowall/')))
  if (!pins.size || !Array.isArray(archives) || archives.length !== pins.size) throw new Error('Incomplete plugin archives')
  for (const item of archives) {
    if (!pins.has(item.name) || pins.get(item.name) !== item.version) throw new Error('Unexpected plugin archive or version')
    pins.delete(item.name)
  }
}

function destination(target, version) {
  const platform = { 'win-x64': 'win32', 'linux-x64': 'linux', 'mac-arm64': 'darwin', 'mac-x64': 'darwin' }[target]
  if (!platform || !/^9\.\d+\.\d+$/u.test(version)) throw new Error('Invalid desktop publication target or version')
  const config = resolveZeroWallReleaseConfig({
    DSH_DESKTOP_APP_ID: 'com.zerowallscience.desktop',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: 'latest',
  }, platform, target.split('-')[1])
  const filename = platform === 'darwin' ? 'stable-mac.yml' : platform === 'linux' ? 'stable-linux.yml' : 'stable.yml'
  return { origin: config.origin, prefix: config.binaryKeyPrefix + '/' + version + '/' + target, pointer: config.keyPrefix + '/' + filename }
}

/** Reject a feed for a different architecture, payload, channel, signing team or source tree. */
export function verifyMacFeed(info, yaml, zipSize, zipDigest) {
  if (!['mac-arm64', 'mac-x64'].includes(info.target) || info.preview !== false || info.dirty !== false ||
      info.teamId !== 'RW4KSAZTM7' || info.notarized !== true) throw new Error('Unverified Mac package')
  const { origin, prefix, pointer } = destination(info.target, info.version)
  const base = 'zerowall-science-' + info.version + '-' + info.target
  const url = origin + '/' + prefix + '/' + base + '.zip'
  const feed = load(yaml)
  const zip = feed?.files?.[0]
  if (feed?.version !== info.version || !Array.isArray(feed.files) || feed.files.length !== 1 ||
      zip?.url !== url || zip.size !== zipSize || zip.sha512 !== zipDigest ||
      (feed.path !== undefined && feed.path !== url) || (feed.sha512 !== undefined && feed.sha512 !== zipDigest)) {
    throw new Error('Mac update feed does not match the signed ZIP')
  }
  return { prefix, pointer }
}

/**
 * Stage the four newui release directories from the same verified files used for stable updates.
 * @param {object} options - Approved release, signed file hashes, file access and immutable uploader.
 * @returns {Promise<[string, string][]>} Local feed names and public keys to switch after staging.
 */
export async function stagePlatformFeeds({ inventory, version, commit, files, releaseDate, releaseNotes, size, sha512, write, upload }) {
  const plans = []
  for (const target of ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64']) {
    const info = inventory.get(target)
    if (info?.target !== target || info.version !== version || info.commit !== commit) throw new Error('Mismatched desktop inventory: ' + target)
    const { origin, prefix, pointer } = destination(target, version)
    const base = 'zerowall-science-' + version + '-' + target
    const mac = target.startsWith('mac-')
    const feed = mac ? 'stable-' + target + '.yml' : pointer.split('/').at(-1)
    const binaries = mac ? [base + '.dmg', base + '.zip', base + '.zip.blockmap', feed]
      : target === 'win-x64' ? [base + '.exe', base + '.exe.blockmap', base + '.exe.plugins.json'] : [base + '.AppImage']
    const manifest = { version, target, commit, files: [] }
    if (mac) {
      if (info.notarized !== true || info.teamId !== 'RW4KSAZTM7') throw new Error('Unsigned Mac release')
      Object.assign(manifest, { teamId: info.teamId, notarized: true })
    }
    for (const name of binaries) {
      const sha256 = files[name]
      if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('Missing signed release digest for ' + name)
      manifest.files.push({ key: prefix + '/' + name, bytes: await size(name), sha256 })
    }
    if (!mac) {
      const first = manifest.files[0]
      const url = origin + '/' + first.key
      const hash = await sha512(binaries[0])
      await write(feed, dump({ version, files: [{ url, sha512: hash, size: first.bytes }],
        path: url, sha512: hash, releaseDate, releaseNotes }, { lineWidth: -1 }))
      binaries.push(feed)
    }
    const record = target + '-release.json'
    await write(record, JSON.stringify(manifest, null, 2) + '\n')
    plans.push({ prefix, binaries, record, feed, pointer })
  }
  for (const { prefix, binaries, record } of plans) {
    for (const name of binaries) await upload(name, prefix + '/' + name)
    await upload(record, prefix + '/release.json')
  }
  return plans.map(({ feed, pointer }) => [feed, pointer])
}

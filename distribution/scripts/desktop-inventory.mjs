/** Validate the release inventory before the first publication write. */
import { load } from 'js-yaml'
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

/** Reject a feed for a different architecture, payload, channel, signing team or source tree. */
export function verifyMacFeed(info, yaml, zipSize, zipDigest) {
  if (!['mac-arm64', 'mac-x64'].includes(info.target) || info.preview !== false || info.dirty !== false ||
      info.teamId !== 'RW4KSAZTM7' || info.notarized !== true) throw new Error('Unverified Mac package')
  const config = resolveZeroWallReleaseConfig({
    DSH_DESKTOP_APP_ID: 'com.zerowallscience.desktop',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: 'latest',
  }, 'darwin', info.target.slice(4))
  const prefix = config.binaryKeyPrefix + '/' + info.version + '/' + info.target
  const base = 'zerowall-science-' + info.version + '-' + info.target
  const url = config.origin + '/' + prefix + '/' + base + '.zip'
  const feed = load(yaml)
  const zip = feed?.files?.[0]
  if (feed?.version !== info.version || !Array.isArray(feed.files) || feed.files.length !== 1 ||
      zip?.url !== url || zip.size !== zipSize || zip.sha512 !== zipDigest ||
      (feed.path !== undefined && feed.path !== url) || (feed.sha512 !== undefined && feed.sha512 !== zipDigest)) {
    throw new Error('Mac update feed does not match the signed ZIP')
  }
  return { prefix, pointer: config.keyPrefix + '/stable-mac.yml' }
}

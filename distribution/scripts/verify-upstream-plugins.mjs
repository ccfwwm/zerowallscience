/** Compare the frozen Desktop installation with reviewed pins and anonymous public npm metadata. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { gt, valid } from 'semver'
import { evaluatePluginCompatibility } from '../../packages/boot/app-boot/src/plugin-compatibility.ts'

const hostPath = 'apps/desktop-host'
const registry = 'https://registry.npmjs.org/'
const timeoutMs = 10_000

async function manifest(root, directory) {
  try {
    return JSON.parse(await readFile(join(root, directory, 'package.json'), 'utf8'))
  } catch {
    throw new Error(`Cannot read ${directory}/package.json. Check the checkout and the frozen workspace installation.`)
  }
}

async function latest(name, request) {
  const url = registry + encodeURIComponent(name) + '/latest'
  let failure
  for (let attempt = 1; attempt <= 2; attempt++) {
    const signal = AbortSignal.timeout(timeoutMs)
    try {
      const response = await request(url, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' })
      if (response.ok) return await response.json()
      failure = 'HTTP ' + response.status
      await response.body?.cancel()
      if (![408, 429].includes(response.status) && response.status < 500) break
    } catch (error) {
      // A proxy or response body may contain private diagnostics.
      failure = signal.aborted || error?.name === 'TimeoutError' ? 'timeout'
        : error instanceof SyntaxError ? 'invalid JSON' : 'network error'
    }
  }
  throw new Error(`${url} returned ${failure}. Check public npm access and the latest tag, then retry.`)
}

function compatible(pkg, version, source) {
  const mismatch = evaluatePluginCompatibility(pkg, {}, version)
  if (mismatch) {
    throw new Error(`${source} is incompatible with DSH ${version} (${JSON.stringify(mismatch.requirements)}). Review the plugin and runtime together.`)
  }
}

async function checkPlugin(root, name, host, science, lock, request) {
  const pin = host.dependencies?.[name]
  if (typeof pin !== 'string' || valid(pin) !== pin) throw new Error('Pin an exact version in Desktop Host dependencies.')
  if (science.peerDependencies?.[name] !== '>=' + pin) {
    throw new Error(`Unreviewed pin ${pin}. Align the Science peer minimum with the reviewed Desktop Host version.`)
  }
  const installed = await manifest(root, hostPath + '/node_modules/' + name)
  if (installed.name !== name || installed.version !== pin) {
    throw new Error(`Installed ${installed.name}@${installed.version}, expected ${name}@${pin}. Restore the frozen workspace installation.`)
  }
  const entry = lock?.importers?.[hostPath]?.dependencies?.[name]
  const integrity = lock?.packages?.[name + '@' + pin]?.resolution?.integrity
  if (entry?.specifier !== pin || entry.version?.split('(')[0] !== pin || !integrity) {
    throw new Error(`The Desktop Host lock entry does not match ${pin}. Review pnpm-lock.yaml and the pinned version.`)
  }
  compatible(installed, host.version, 'Installed plugin')
  const published = await latest(name, request)
  if (published?.name !== name || typeof published.version !== 'string' || valid(published.version) !== published.version) {
    throw new Error('The public npm latest response has an unexpected identity. Verify the package and tag.')
  }
  if (published.version !== pin) {
    const reason = gt(published.version, pin) ? 'outdated pin' : 'unreviewed upgrade or moved tag'
    throw new Error(`${reason} (pinned ${pin}, npm latest ${published.version}). Review the release, license, patches, Science peer and lockfile before packaging.`)
  }
  compatible(published, host.version, 'Public npm plugin')
  if (published.dist?.integrity !== integrity) throw new Error('Public npm integrity differs from pnpm-lock.yaml. Verify the archive before packaging.')
  return name + '@' + pin
}

/**
 * Check the upstream overrides without loading plugin code or changing the installation.
 * @param {string} root - Workspace root after the frozen dependency install.
 * @param {typeof fetch} request - Anonymous npm metadata transport.
 * @returns {Promise<string[]>} Verified package names and versions in profile order.
 */
export async function verifyUpstreamPlugins(root, request = fetch) {
  const [workspace, host, science] = await Promise.all(['.', hostPath, 'distribution/science'].map(path => manifest(root, path)))
  if (!valid(workspace.version) || host.version !== workspace.version) throw new Error('Desktop Host must use the workspace DSH version.')
  const overrides = host.dsh?.installation?.profileOverrides
  if (!Array.isArray(overrides) || overrides.some(name => typeof name !== 'string' || !/^(?:@[\w.-]+\/)?[a-z0-9][\w.-]*$/u.test(name))) {
    throw new Error('Check the Desktop Host profileOverrides package names.')
  }
  const names = overrides.filter(name => !name.startsWith('@zerowall/'))
  const missing = Object.keys(science.peerDependencies ?? {}).filter(name =>
    !name.startsWith('@zerowall/') && Object.hasOwn(host.dependencies ?? {}, name) && !names.includes(name))
  if (!names.length || new Set(names).size !== names.length || missing.length) {
    throw new Error('Check missing or duplicate upstream profileOverrides. Expected all direct Science plugin peers. ' + missing.join(', '))
  }
  let lock
  try {
    lock = load(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'))
  } catch {
    throw new Error('Cannot read pnpm-lock.yaml. Restore the reviewed lockfile before packaging.')
  }
  const checks = await Promise.allSettled(names.map(name => checkPlugin(root, name, host, science, lock, request)))
  const failures = checks.flatMap((result, index) => result.status === 'rejected' ? [names[index] + ' — ' + result.reason.message] : [])
  if (failures.length) throw new Error('Upstream plugin checks failed. Packaging must stop.\n' + failures.join('\n'))
  return checks.map(result => result.value)
}

if (import.meta.main) {
  try {
    const verified = await verifyUpstreamPlugins(fileURLToPath(new URL('../../', import.meta.url)))
    console.log('Verified upstream Desktop plugins against public npm latest and DSH compatibility.\n' + verified.join('\n'))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

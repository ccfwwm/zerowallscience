/** Load the exact release archives outside the monorepo, without falling back to workspace links. */
import { pnpmInvocation } from '../../scripts/pnpm-invocation.ts'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import { parseArgs } from 'node:util'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const { values } = parseArgs({ options: { registry: { type: 'boolean' } } })
const root = resolve('.artifacts/zerowall-npm')
const { packages } = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
const dependencies = Object.fromEntries(packages.map(pkg => [pkg.name, values.registry ? pkg.version : 'file:' + join(root, pkg.file).replaceAll('\\', '/')]))
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const overrides = { ...dependencies }
for (const { name } of packages) {
  const source = name === '@zerowall/dsh-bundle-science' ? 'science' : 'plugins/' + name.split('/')[1]
  const manifest = JSON.parse(await readFile('distribution/' + source + '/package.json', 'utf8'))
  for (const key of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if (key === 'dsh' || key === '@deepseek-ai/dsh' || key.startsWith('@deepseek-ai/dsh-')) overrides[key] = version
  }
}
const policy = { overrides, registry: 'https://registry.npmjs.org/' }
if (values.registry) policy.minimumReleaseAgeExclude = packages.map(item => item.name + '@' + item.version)
const install = pnpmInvocation(['install', '--no-frozen-lockfile', '--ignore-scripts'])
const check = ['distribution/scripts/check-plugin-install.mjs']
const cwd = await mkdtemp(join(tmpdir(), 'ZeroWall 科研 '))
try {
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, dependencies, packageManager: 'pnpm@11.28.5' }))
  await writeFile(join(cwd, 'pnpm-workspace.yaml'), JSON.stringify(policy))
  execFileSync(install.command, install.args, { cwd, stdio: 'inherit' })
  check.push(cwd)
  if (values.registry) {
    const lock = load(await readFile(join(cwd, 'pnpm-lock.yaml'), 'utf8'))
    for (const { name, version, integrity } of packages) {
      if (lock.packages[name + '@' + version]?.resolution.integrity !== integrity) {
        throw new Error('Registry installation digest mismatch for ' + name + '@' + version)
      }
    }
    check.push('--output', join(root, 'registry-validation.json'))
  }
  execFileSync(process.execPath, check, { stdio: 'inherit' })
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}

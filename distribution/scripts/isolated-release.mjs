/** Load the exact release archives outside the monorepo, without falling back to workspace links. */
import { pnpmInvocation } from '../../scripts/pnpm-invocation.ts'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cwd = await mkdtemp(join(tmpdir(), 'ZeroWall 科研 '))
const root = resolve('.artifacts/zerowall-npm')
const { packages } = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
const dependencies = Object.fromEntries(packages.map(pkg => [pkg.name, 'file:' + join(root, pkg.file).replaceAll('\\', '/')]))
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const overrides = { ...dependencies }
for (const { name } of packages) {
  const source = name === '@zerowall/dsh-bundle-science' ? 'science' : 'plugins/' + name.split('/')[1]
  const manifest = JSON.parse(await readFile('distribution/' + source + '/package.json', 'utf8'))
  for (const key of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if (key === 'dsh' || key === '@deepseek-ai/dsh' || key.startsWith('@deepseek-ai/dsh-')) overrides[key] = version
  }
}
await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, dependencies, packageManager: 'pnpm@11.28.5' }))
await writeFile(join(cwd, 'pnpm-workspace.yaml'), JSON.stringify({ overrides }))
if (!process.env.npm_execpath) throw new Error('Invoke with pnpm')
const install = pnpmInvocation(['install', '--no-frozen-lockfile', '--ignore-scripts'])
execFileSync(install.command, install.args, { cwd, stdio: 'inherit' })
execFileSync(process.execPath, ['distribution/scripts/check-plugin-install.mjs', cwd], { stdio: 'inherit' })

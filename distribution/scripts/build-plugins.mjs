/** Compile changed ZeroWall plugins and their consumers in pnpm workspace order. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pnpmInvocation } from '../../scripts/pnpm-invocation.ts'
import { releasePackageDirectories } from './release-packages.mjs'

const root = resolve(import.meta.dirname, '../..')
const cache = join(root, 'node_modules', '.cache', 'zerowall-plugins')
const force = process.argv.includes('--force') || Boolean(process.env.CI)
const skip = new Set(['node_modules', 'lib', 'test', 'tests', 'coverage', '__pycache__', '.DS_Store', '.git', '.cache'])
function* files(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (skip.has(entry.name) || entry.name.startsWith('.typert-build-')) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* files(path)
    else if (entry.isFile() || entry.isSymbolicLink()) yield path
  }
}
function fingerprint(paths, seed = '') {
  const hash = createHash('sha256').update(seed)
  for (const path of paths) {
    const data = readFileSync(path)
    hash.update(JSON.stringify([relative(root, path), data.length])).update(data)
  }
  return hash.digest('hex')
}
const platform = fingerprint([
  ...['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', 'packages/skill/skill/src/index.ts',
    'distribution/scripts/build-plugins.mjs', 'distribution/scripts/build-plugin.mjs', 'distribution/scripts/generate-remote.mjs'].map(file => join(root, file)),
  ...globSync(['packages/*/*/lib/**/*.d.ts', 'vendor/*/lib/**/*.d.ts', 'packages/*/*/package.json',
    'packages/*/typert-generator/lib/**/*.js'], { cwd: root }).sort().map(path => join(root, path)),
], JSON.stringify([process.version, process.arch, process.platform, process.env.npm_config_user_agent]))
const workspace = new Map()
for (const dir of await releasePackageDirectories(root)) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const input = fingerprint(files(dir), platform)
  const output = join(dir, 'lib')
  const stamp = join(cache, pkg.name.split('/').at(-1) + '.sha256')
  const previous = existsSync(stamp) ? readFileSync(stamp, 'utf8') : ''
  const digest = () => existsSync(output) ? fingerprint(files(output), input) : ''
  const dirty = force || !previous || previous !== (pkg.scripts?.build ? digest() : input)
  const dependencies = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies })
  workspace.set(pkg.name, { pkg, dir, input, digest, dirty, dependencies, stamp })
}
function needsBuild(name, visited = new Set()) {
  const item = workspace.get(name)
  if (!item || visited.has(name)) return false
  visited.add(name)
  return item.dirty || item.dependencies.some(dep => needsBuild(dep, visited))
}
const plugins = [...workspace.values()].filter(item => item.pkg.scripts?.build)
const changed = plugins.filter(item => needsBuild(item.pkg.name))
console.log(`ZeroWall plugins: ${changed.length} to build, ${plugins.length - changed.length} reused`)
if (changed.length) {
  const invocation = pnpmInvocation(['-r', ...changed.flatMap(item => ['--filter', item.pkg.name]), 'run', 'build'])
  execFileSync(invocation.command, invocation.args, { cwd: root, stdio: 'inherit' })
}
mkdirSync(cache, { recursive: true })
for (const item of workspace.values()) {
  if (item.pkg.scripts?.build && !changed.includes(item)) continue
  if (fingerprint(files(item.dir), platform) !== item.input) throw new Error(`Inputs changed during build: ${item.pkg.name}. Run the build again.`)
  const value = item.pkg.scripts?.build ? item.digest() : item.input
  if (!value) throw new Error(`Missing build outputs: ${item.pkg.name}`)
  const temp = item.stamp + '.' + process.pid
  writeFileSync(temp, value)
  renameSync(temp, item.stamp)
}

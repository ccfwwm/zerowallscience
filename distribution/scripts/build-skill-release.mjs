/** Stage one independently versioned skill and a candidate schema-1 index. No uploads or tracked changes. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import semver from 'semver'

const root = resolve(import.meta.dirname, '../..')
const digest = data => createHash('sha256').update(data).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))

/** Collect one directory, excluding other registered skills, repository metadata and generated caches. */
async function collect(base, prefix, files, excluded, directory = base) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name)
    if (excluded.has(path) || ['.git', '.DS_Store', 'node_modules', '__pycache__'].includes(item.name) || item.name.endsWith('.pyc')) continue
    if (item.isDirectory()) await collect(base, prefix, files, excluded, path)
    else if (item.isFile()) files[prefix + relative(base, path).replaceAll('\\', '/')] = await readFile(path)
    else throw new Error('Invalid skill resource: ' + item.name)
  }
}

/**
 * Prepare exactly one archive. The mutable catalog stays in a separate staging directory until publication.
 * @param name - Bundled skill name.
 * @param version - New exact semantic version.
 * @param notes - English and Chinese changes.
 * @param output - Empty staging directory under the caller's control.
 * @returns Updated index and immutable archive path.
 */
export async function stageSkill(name, version, notes, output) {
  if (!output || !notes.en?.trim() || !notes.zh?.trim() || semver.valid(version) !== version) throw new Error('Provide an output directory, a version and both release notes.')
  const resources = join(root, 'distribution/plugins/dsh-plugin-skills/resources')
  const bundled = await json(join(resources, 'catalog.json'))
  const row = bundled.find(skill => skill.name === name)
  if (!row || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) throw new Error('Select an existing bundled skill.')
  const catalog = await json(join(root, 'market/catalog/skills.json'))
  const current = catalog.skills.find(skill => skill.names.includes(name))
  const member = current?.members?.find(skill => skill.name === name)
  if (current?.names.length > 1 && !member) throw new Error('Add suite member metadata first.')
  const previous = member ?? current
  if ((previous && !semver.gt(version, previous.version)) || semver.lt(version, row.version)) throw new Error('Choose a newer release version.')
  const files = {}
  const directory = dirname(join(resources, row.path))
  const excluded = new Set(bundled.map(skill => dirname(join(resources, skill.path))))
  await collect(directory, name + '/', files, excluded)
  if (row.topic === 'science-research') {
    const shared = dirname(directory)
    for (const file of ['runtime.md', 'credentials.md', 'source.json']) files[file] = await readFile(join(shared, file))
    await collect(join(shared, 'licenses'), 'licenses/', files, excluded)
  }
  const instruction = files[name + '/SKILL.md']
  if (!instruction || digest(instruction) !== row.sha256) throw new Error('Refresh the bundled instruction checksums before packaging.')
  const paths = Object.keys(files).sort()
  if (paths.filter(path => path.endsWith('/SKILL.md')).length !== 1 || paths.length > 10000 ||
      paths.reduce((size, path) => size + files[path].length, 0) > 256 * 1024 * 1024) throw new Error('Invalid skill count or expanded archive size.')
  const bytes = zipSync(Object.fromEntries(paths.map(path => [path, [files[path], { mtime: new Date(2026, 0, 1) }]])), { level: 9 })
  if (bytes.length > 64 * 1024 * 1024) throw new Error('Skill ZIP exceeds the importer limit.')
  const key = 'skills/' + name + '/' + version + '.zip'
  const archive = { url: 'https://zerowall.chengxunkeji.cn/stable/catalog/' + key, bytes: bytes.length, sha256: digest(bytes) }
  const release = { version, notes, source: row.source, instructionSha256: row.sha256,
    title: previous?.title ?? { en: name }, description: { ...previous?.description, en: row.description.trim() } }
  if (member) Object.assign(member, release, { archive })
  else if (current) Object.assign(current, release, archive)
  else catalog.skills.push({ id: name, ...release, ...archive, names: [name] })
  const path = join(output, key)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes, { flag: 'wx' })
  await writeFile(join(output, 'skills.json'), JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' })
  return { catalog, path }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [name, version, en, zh, output] = process.argv.slice(2)
  const { path } = await stageSkill(name, version, { en, zh }, output)
  console.log('Staged release at', path)
}

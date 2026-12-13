/** Collect only native runtimes that passed each target's desktop checks. */
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = 'distribution/plugins/dsh-plugin-python/resources/runtime'
const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex')
for (const [name, target] of Object.entries({
  'win-x64': 'win32-x64', 'linux-x64': 'linux-x64', 'mac-arm64': 'darwin-arm64', 'mac-x64': 'darwin-x64',
})) {
  const input = join('.artifacts/python-inputs', 'python-' + name)
  const output = name === 'win-x64' ? root : join(root, 'targets', target)
  const uv = name === 'win-x64' ? 'uv.exe' : 'uv'
  const meta = JSON.parse(await readFile(join(input, 'runtime.json'), 'utf8'))
  if (meta.schema !== 1 || meta.platform + '-' + meta.arch !== target || meta.uv !== uv ||
      meta.uvVersion !== '0.13.7' || meta.requirements !== 'core.lock' || meta.files.length !== 0 ||
      meta.uvSha256 !== await digest(join(input, uv)) || meta.revision !== await digest(join(input, 'core.lock'))) {
    throw new Error('Incompatible or damaged Python resources for ' + name)
  }
  await mkdir(output, { recursive: true })
  for (const file of ['runtime.json', uv, 'core.lock', 'base-constraints.txt', 'core.in', 'licenses',
    'ocr-v5.json', 'skill-capabilities.json', 'science-capabilities.json']) {
    await cp(join(input, file), join(output, file), { recursive: true })
  }
}

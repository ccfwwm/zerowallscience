/** Bundled instructions for the image generation and editing tools. */
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { SkillProvider } from '@deepseek-ai/dsh-skill'
import { PACKAGE_ROOT } from '../root.js'

/**
 * Provide the packaged Skill and its resources without copying user Skills.
 * @returns The provider owned by this plugin's lifecycle.
 */
export function createImageSkillProvider(): SkillProvider {
  const definitions = [
    { name: 'image-generation', description: 'Generate or edit images with the configured image model, protocol, size and quality.' },
    { name: 'gpt-image-generator', description: 'Compatibility alias for image-generation.' },
  ].map(({ name, description }) => {
    const root = resolve(PACKAGE_ROOT, 'skills', 'image-generation')
    const path = resolve(root, 'SKILL.md')
    return {
      name,
      description,
      // The compatibility alias remains addressable by the model and by
      // historical invocations, while user-facing catalogs show only the
      // current skill name.
      invocation: { modelInvocable: true, userInvocable: name === 'image-generation' },
      provider: 'zerowall-image-create', source: 'bundled' as const,
      metadata: { ownerPackage: '@zerowall/dsh-imagecreate', ...(name === 'gpt-image-generator' ? { compatibilityAliasFor: 'image-generation' } : {}) },
      resourceBase: { kind: 'directory' as const, path: root }, rank: name === 'image-generation' ? 100 : 101,
      locator: pathToFileURL(path), path,
    }
  })
  return {
    name: 'zerowall-image-create',
    async list() { return definitions },
    async get(candidate) {
      const descriptor = definitions.find(row => row.provider === candidate.provider && row.name === candidate.name)
      if (descriptor === undefined) return undefined
      return { ...descriptor, content: (await readFile(descriptor.path, 'utf8')).replace(/^---[\s\S]*?---\s*/, '') }
    },
  }
}

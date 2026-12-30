import science from '@zerowall/dsh-bundle-science/package.json' with { type: 'json' }

/** Bundles selected for a new ZeroWall Desktop profile; existing selections remain user-owned. */
export const ZEROWALL_DEFAULT_BUNDLES = [...science.zerowall.defaultBundles, science.name] as const

/** The Desktop distribution requires these even after a repair or an older profile migration. */
export const DESKTOP_REQUIRED_BUNDLES = new Set<string>([
  '@zerowall/dsh-plugin-ai-cloud', '@zerowall/dsh-plugin-brand-ui',
  'dsh-free-search', 'dsh-better-sidebar', science.name,
])

/** Installed bundles that may receive a profile generation independently of the application. */
export const ZEROWALL_PROFILE_OVERRIDES = [...ZEROWALL_DEFAULT_BUNDLES, 'dsh-ssh-ops', '@michengai/dsh-archive-manager']


/** Published and legacy ZeroWall package identities accepted during profile migration. */
export const ZEROWALL_PACKAGE_RENAMES: Readonly<Record<string, string>> = {
  '@ccfwwm/dsh-plugin-ai-cloud': '@zerowall/dsh-plugin-ai-cloud',
  '@ccfwwm/dsh-plugin-brand-ui': '@zerowall/dsh-plugin-brand-ui',
  '@ccfwwm/dsh-bundle-science': '@zerowall/dsh-bundle-science',
  '@zerowallscience/dsh-bundle-science': '@zerowall/dsh-bundle-science',
  '@zerowallscience/plugin-images': '@zerowall/dsh-imagecreate',
  '@zerowallscience/plugin-claude-code': '@zerowall/dsh-claude-coderun',
  'dsh-zotero': '@zerowall/dsh-zotero',
}

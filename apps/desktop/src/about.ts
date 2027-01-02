/** Public product identity and localized About content; excludes account and filesystem diagnostics. */
export const PRODUCT_LINKS = {
  website: 'https://zerowallscience.org/', docs: 'https://zerowallscience.org/docs/',
  github: 'https://github.com/ccfwwm/zerowallscience', releases: 'https://github.com/ccfwwm/zerowallscience/releases',
  issues: 'https://github.com/ccfwwm/zerowallscience/issues',
} as const

const en = {
  description: 'A research workspace for AI conversations, literature, scientific tools and automated workflows.',
  versions: 'Version {product}',
  attribution: 'Built on DeepSeek Harness and Cordis. Core components retain their upstream licenses. ZeroWall plugins carry their own licenses. See the repository for source and notices.',
  website: 'Official website', docs: 'Documentation', github: 'GitHub source', releases: 'Release notes', issues: 'Report an issue', copy: 'Copy version', copied: 'Version copied', copyFailed: 'Could not copy. Try again.',
  migration: 'Imported {files} files · {conflicts} conflicts retained · {credentials} encrypted credentials · {failures} credentials need a new sign-in',
  migrationPartial: 'Migration partly completed. You can use the workspace.',
  migrationComplete: 'Your data has been imported',
  migrationRetry: '{failures} imports could not finish. The originals are safe. Use the application menu to retry.',
  migrationReport: 'Open migration records',
  retryHistory: 'Restart and retry importing old conversations',
}
const zh = {
  description: '科研工作台：AI 对话、文献整理、科学工具和自动化工作流。',
  versions: '版本 {product}',
  attribution: '基于 DeepSeek Harness 与 Cordis 构建。核心组件保留上游许可证，ZeroWall 插件使用各自许可证。源代码及许可说明见 GitHub 仓库。',
  website: '官方网站', docs: '使用文档', github: 'GitHub 源代码', releases: '更新说明', issues: '反馈问题', copy: '复制版本', copied: '已复制版本号', copyFailed: '复制失败，请重试',
  migration: '已导入 {files} 个文件 · 保留 {conflicts} 项冲突 · {credentials} 项凭据已加密迁移 · {failures} 项凭据需重新登录',
  migrationPartial: '部分数据已迁移，可以继续使用工作台',
  migrationComplete: '数据迁移完成',
  migrationRetry: '有 {failures} 项导入未完成。旧数据已保留，可从“应用”菜单手动重试。',
  migrationReport: '打开迁移记录',
  retryHistory: '重启并重试导入旧会话',
}
/** @param locale - Active shell locale. @returns Complete About labels. */
export function aboutCopy(locale: string): typeof en { return locale.startsWith('zh') ? zh : en }

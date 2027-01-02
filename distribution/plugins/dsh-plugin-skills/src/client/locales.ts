/** Typed copy shared by the settings page and plugin configuration. */
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
export const NS = 'zerowall.skills'
export const en = {
  title: 'Skills', description: 'Optional skills load on demand. Skills you disable stay off.',
  onDemand: 'On demand', restore: 'Restore bundled skill', removeBundled: 'Remove bundled skill', removed: 'Removed',
  diff: 'Instruction changes', before: 'Current', after: 'Replacement', truncated: 'Only the first changes are shown.', unchanged: 'Instructions match',

  pluginDescription: 'These instructions help the model use this plugin. Their switch controls instructions, not plugin activation.', enableInstructions: 'Provide instructions to the model',
  search: 'Search skills', refresh: 'Refresh', source: 'Folder, ZIP, Markdown or public GitHub URL', preview: 'Preview import', install: 'Import disabled', replace: 'Replace conflicting names',
  global: 'All workspaces', workspace: 'Selected workspace', workspacePath: 'Select workspace', importNote: 'Previewing and importing never run scripts or install dependencies. Enable an imported skill after review.',
  enabled: 'Enabled', disabled: 'Disabled', shadowed: 'Overridden', enable: 'Enable skill', remove: 'Remove imported skill', detail: 'View instructions', close: 'Close',
  'science-research': 'DeepMind science research', bionemo: 'BioNeMo',
  allTopics: 'All topics', topics: 'Filter by topic', scope: 'Applies to', scopeHint: 'Choose a workspace to edit its skills.', integrityDescription: 'Check literature, text, figures, data and statistics, then export evidence reports to Word, HTML and PDF.',
  scienceDescription: 'Explore literature and scientific databases, analyze genomes and proteins.',
  core: 'Core', 'academic-research': 'Academic research', 'remote-research': 'Remote research', 'paper-download': 'Literature acquisition', 'research-integrity': 'Research integrity', omics: 'Omics', 'molecular-science': 'Molecular science', documents: 'Documents', computing: 'Computing', 'specialist-science': 'Specialist science', plugin: 'Plugin instructions', imported: 'Imported',
  enableTopic: 'Enable topic', disableTopic: 'Disable topic', requirements: 'Python dependencies', license: 'License', conflict: 'Name conflict', empty: 'No matching skills', incomplete: 'Some sources could not be read. Existing entries remain visible; refresh to retry.',
  failed: 'Operation failed. Your previous state is retained.', saved: 'Saved', importedDisabled: 'Imported and kept disabled', loading: 'Loading', removeNote: 'Imported files are retained as a backup.',
} as const
export type SkillsKey = keyof typeof en
export type SkillsTranslate = Translate<SkillsKey>
export const zh: Record<SkillsKey, string> = {
  title: 'Skills 管理', description: '可选技能按需加载，手动停用后不会自动开启',
  onDemand: '按需加载', restore: '恢复内置技能', removeBundled: '移除内置技能', removed: '已移除',
  diff: '指令差异', before: '当前内容', after: '新版内容', truncated: '仅显示前部分差异', unchanged: '指令内容一致',

  pluginDescription: '这些说明帮助模型使用本插件；开关仅控制说明是否提供给模型，不控制插件启停', enableInstructions: '向模型提供使用说明',
  search: '搜索技能', refresh: '刷新', source: '文件夹、ZIP、Markdown 路径或公开 GitHub 地址', preview: '预览导入', install: '导入并保持停用', replace: '替换同名项',
  global: '所有项目', workspace: '所选项目', workspacePath: '选择项目目录', importNote: '预览和导入不会运行脚本或安装依赖；审核内容后再启用',
  enabled: '已启用', disabled: '已停用', shadowed: '被同名项覆盖', enable: '启用 Skill', remove: '移除导入项', detail: '查看指令', close: '关闭',
  'science-research': 'DeepMind 科学研究', bionemo: 'BioNeMo 生物模型',
  allTopics: '全部专题', topics: '按专题筛选', scope: '适用范围', scopeHint: '选择项目目录后可单独管理该项目的技能', integrityDescription: '核查文献、正文、图件、数据和统计，生成带证据的 Word、HTML 和 PDF 报告',
  scienceDescription: '检索文献和科学数据库，分析基因组与蛋白质',
  core: '核心工作流', 'academic-research': '学术研究', 'remote-research': '远程科研', 'paper-download': '文献获取', 'research-integrity': '科研诚信', omics: '组学', 'molecular-science': '分子科学', documents: '文档', computing: '计算', 'specialist-science': '专项科研', plugin: '插件使用说明', imported: '用户导入',
  enableTopic: '启用专题', disableTopic: '停用专题', requirements: 'Python 依赖', license: '许可证', conflict: '同名冲突', empty: '没有匹配的技能', incomplete: '部分来源读取失败，已保留现有条目；可刷新重试',
  failed: '操作失败，已保留原有状态', saved: '已保存', importedDisabled: '已导入，保持停用', loading: '加载中', removeNote: '移除后保留导入文件作为备份',
}
declare module '@deepseek-ai/dsh-client-ui-slots/client' { interface LocaleNamespaceMap { 'zerowall.skills': SkillsKey } }

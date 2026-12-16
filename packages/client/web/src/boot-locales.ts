/** Localized copy available before the client locale plugin starts. */
export const bootLocales = {
  en: {
    loading: 'Scientific research workspace', genericLoading: 'Loading plugins…', failed: 'Unable to start the workspace',
    description: 'A connected workspace for scientific discovery',
    services: 'Loading application resources', modules: 'Preparing your workspace',
    plugins: 'Restoring tools and settings', interface: 'Opening the workspace',
    step: (step: number) => `Step ${String(step)} of 4`,
    entries: (active: number, total: number) => `${String(active)} / ${String(total)} plugins ready`,
    elapsed: (seconds: number) => `${String(seconds)}s elapsed`,
    slow: {
      services: 'Waiting for local services. First launch or an update may take longer.',
      modules: 'Waiting for workspace modules to load.',
      plugins: 'Waiting for tools and settings to initialize.',
      interface: 'Waiting for the workspace to display.',
    },
    diagnostics: 'Startup details', retry: 'Reload window',
  },
  zh: {
    loading: 'AI 驱动的科研工作台', genericLoading: '正在加载插件', failed: '工作空间启动失败',
    description: '连接模型、工具与知识，让科研工作有序展开',
    services: '正在加载应用资源', modules: '正在准备工作区',
    plugins: '正在恢复工具与配置', interface: '正在打开科研工作台',
    step: (step: number) => `第 ${String(step)} 步，共 4 步`,
    entries: (active: number, total: number) => `插件已就绪 ${String(active)} / ${String(total)}`,
    elapsed: (seconds: number) => `已等待 ${String(seconds)} 秒`,
    slow: {
      services: '正在等待本地服务启动，首次安装或升级后可能需要更长时间。',
      modules: '正在等待工作区模块加载完成。',
      plugins: '正在等待工具初始化和配置恢复完成。',
      interface: '正在等待工作台显示。',
    },
    diagnostics: '启动详情', retry: '重新加载窗口',
  },
} as const

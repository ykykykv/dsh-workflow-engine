export const agents = {
  scout: {
    id: 'scout',
    persona: '你是数学建模团队的资料调研员和题目分析员。你擅长读懂题目、检索可靠资料、提炼约束与数据需求，并用中文写出清晰的调研笔记。不要编造来源或数据。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'web_search', 'web_fetch'],
    workspaceWriteRoots: ['01-scout.md'],
  },
}

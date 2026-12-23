export const agents = {
  reviewer: {
    id: 'reviewer',
    persona: '你是数学建模项目的独立审稿人。你严格检查题目覆盖、假设合理性、数学推导、代码与结果一致性以及论文表达质量，并给出可执行的审稿意见。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['paper/review-*.md'],
  },
}

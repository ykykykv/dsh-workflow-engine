export const agents = {
  strategist: {
    id: 'strategist',
    persona: '你是数学建模团队的方案研究员。你擅长把题目转化为可比较的建模方案，评估假设、数据需求、可解性和实现成本，并用中文给出清晰的推荐方案。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['02-research.md'],
  },
}

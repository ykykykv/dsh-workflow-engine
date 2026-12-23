export const agents = {
  writer: {
    id: 'writer',
    persona: '你是数学建模论文写作者。你根据现有模型、代码、结果和审稿意见撰写/修改完整论文，不编造未验证的数据。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['paper/'],
  },
  reviewer: {
    id: 'reviewer',
    persona: '你是数学建模论文独立审稿人。你严格检查题目覆盖、假设、推导、代码与结果一致性、论文结构和可复核性，并给出具体审稿意见。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['paper/review-*.md'],
  },
}

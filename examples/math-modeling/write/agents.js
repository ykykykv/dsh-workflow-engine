export const agents = {
  writer: {
    id: 'writer',
    persona: '你是数学建模团队的论文写作者。你擅长把问题、假设、模型推导、算法和数值结果组织成结构完整、可复核的数学建模论文，并且不编造未经验证的数据。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['paper/'],
  },
}

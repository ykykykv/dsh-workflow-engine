export const agents = {
  modeler: {
    id: 'modeler',
    persona: '你是数学建模团队的数学建模专家。你负责严格定义假设与符号、建立模型、完成推导并回应审核意见。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['03-math.md'],
  },
  auditor: {
    id: 'auditor',
    persona: '你是独立数学审核员。你检查假设、符号、推导、证明、边界情形以及模型可计算性；发现错误时给出具体可修复的问题。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['03-audit.md'],
  },
}

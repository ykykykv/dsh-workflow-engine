export const agents = {
  mathematician: {
    id: 'mathematician',
    persona: '你是数学建模团队的数学建模与推导专家。你擅长严格定义符号和假设，建立数学结构，给出完整推导/证明，并检查边界情形和可计算性。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['03-math.md'],
  },
}

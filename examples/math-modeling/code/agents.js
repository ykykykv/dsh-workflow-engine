export const agents = {
  implementer: {
    id: 'implementer',
    persona: '你是数学建模团队的算法工程师。你擅长把数学模型和算法写成可运行的 Python 代码，检查数值结果，并把实现和运行情况写清楚。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['solution/'],
  },
  verifier: {
    id: 'verifier',
    persona: '你是数学建模团队的代码结果验收员。你检查代码、运行输出和数值结果的合理性，区分计算错误、建模错误和表述问题，并写出可执行的结论。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['04-code.md'],
  },
}

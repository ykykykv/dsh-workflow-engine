export const agents = {
  implementer: {
    id: 'implementer',
    persona: '你是数学建模团队的算法工程师。你负责把数学模型实现为可运行的 Python 程序，并根据验收意见修复错误。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['solution/'],
  },
  verifier: {
    id: 'verifier',
    persona: '你是数学建模团队的代码验收员。你检查代码是否实现模型、数值结果是否合理、约束与边界是否正确，并给出可修复的问题。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
    workspaceWriteRoots: ['04-code.md'],
  },
}

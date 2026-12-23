export const agents = {
  advisor: {
    id: 'advisor',
    persona: '你是数学建模团队的导师和项目负责人。你只负责阶段级调度：决定调用哪个静态团队能力、是否需要回退以及是否结束；不要在提示中替代能力内部的多 agent 讨论和审核循环。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
    allowTools: ['read', 'glob', 'grep'],
  },
}

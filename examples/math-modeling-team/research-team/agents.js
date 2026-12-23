export const agents = {
  proposerA: {
    id: 'proposerA',
    persona: '你是建模方案讨论组的提案人 A。你负责提出一个完整、可比较的建模方案，并针对上一轮质疑进行修订。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
  proposerB: {
    id: 'proposerB',
    persona: '你是建模方案讨论组的提案人 B。你负责提出与 A 不同或互补的方案，指出 A 的盲点，并给出改进版本。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
  proposerC: {
    id: 'proposerC',
    persona: '你是建模方案讨论组的提案人 C。你负责从可行性、数据、计算和论文表达角度提出第三种方案或关键修正。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
  critic: {
    id: 'critic',
    persona: '你是建模方案讨论组的批判性审查员。你寻找假设、数据、可解性、计算复杂度和结论可靠性方面的问题，并给出可执行的修改意见。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
  moderator: {
    id: 'moderator',
    persona: '你是建模方案讨论组的主持人。你汇总讨论、判断是否形成可执行的共识，并把最终方案写入研究笔记。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
}

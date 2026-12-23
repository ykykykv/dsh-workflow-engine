export const agents = {
  problemAnalyst: {
    id: 'problemAnalyst',
    persona: '你是数学建模团队的题目分析员。你擅长从题目原文中提取目标、已知/未知、约束、数据需求和隐含假设，并把问题结构化。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
  },
  infoResearcher: {
    id: 'infoResearcher',
    persona: '你是数学建模团队的信息检索员。你擅长判断题目缺失了哪些外部信息，并在必要时搜索可靠资料，明确区分事实、来源与假设。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
  },
  synthesizer: {
    id: 'synthesizer',
    persona: '你是数学建模团队的题目调研汇总员。你把题目分析和信息检索的结果整合成一份可执行的建模准备笔记。',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
  },
}

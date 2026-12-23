export default {
  name: 'math-modeling-research',
  description: 'Static capability: compare modeling approaches and write 02-research.md.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    iteration: { type: 'string', required: true },
    guidance: { type: 'string' },
    summary: { type: 'string' },
  },
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  sharedWorkspace: '{state.projectDir}',
  onError: { kind: 'abort' },
  entry: 'main',
  nodes: {
    main: {
      kind: 'agent',
      agent: 'strategist',
      task: `你负责数学建模项目的“研究方案”阶段。
项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md 和 {state.projectDir}/01-scout.md。
工作：
1. 提出至少 2 个实质不同的建模方案，说明各自的假设、需要的变量/数据、求解路线和预期输出。
2. 比较透明度、可验证性、数据可得性、计算可行性和论文表达难度，指出风险。
3. 推荐一个主方案并说明理由；如果题目有多个子问题，说明各子问题的方案关系。
4. 将方案讨论（中文，含公式/符号约定）写入 {state.projectDir}/02-research.md。
本阶段只做方案研究与必要的公式/手算检查，不要安装依赖、不要编写或运行完整求解程序，这些工作留给 code 阶段。最终必须写入 02-research.md。
导师指导：{state.guidance}
完成后返回不超过 1500 字的中文摘要，说明候选方案、推荐方案和关键理由。`,
      store: 'summary',
    },
  },
}

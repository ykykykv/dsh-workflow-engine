export default {
  name: 'math-modeling-write',
  description: 'Static capability: write the modeling paper to paper/paper.md.',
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
      agent: 'writer',
      task: `你负责数学建模项目的“论文写作”阶段。
项目目录：{state.projectDir}。请读取：
- {state.projectDir}/problem.md
- {state.projectDir}/01-scout.md
- {state.projectDir}/02-research.md
- {state.projectDir}/03-math.md
- {state.projectDir}/04-code.md
- {state.projectDir}/solution/results.json
如有上一版论文或审稿意见，也要读取 {state.projectDir}/paper/paper.md 和 {state.projectDir}/paper/review-*.md（如果存在）。
工作：
1. 写一篇完整的中文数学建模论文到 {state.projectDir}/paper/paper.md。
2. 论文至少包含：摘要、问题重述、假设与符号、模型建立、求解算法/推导、结果与检验、模型评价/局限、参考文献（如使用了外部资料）。
3. 论文中的模型、公式、代码和数值结果必须与现有产物一致；缺数据或未验证的地方要明确标注，不能编造。
4. 如果本次带回了审稿意见或导师指导，要逐项回应并在论文中体现修改。
导师指导：{state.guidance}
完成后返回不超过 1200 字的中文摘要，说明论文结构、核心结论和仍需处理的问题。`,
      store: 'summary',
    },
  },
}

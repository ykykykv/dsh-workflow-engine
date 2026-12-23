export default {
  name: 'math-modeling-math',
  description: 'Static capability: derive the pure mathematical model and write 03-math.md.',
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
      agent: 'mathematician',
      task: `你负责数学建模项目的“纯数学建模与推导”阶段。
项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md 和 {state.projectDir}/02-research.md。
工作：
1. 明确符号、集合/变量、假设及其合理性；写出模型的目标函数、约束、递推/微分/概率结构或算法所需的数学定义。
2. 给出关键推导或证明（不省略关键步骤），说明存在性/唯一性/稳定性/复杂度等能支撑求解的性质（如适用）。
3. 说明从数学结构到可计算步骤的对应关系，指出必须由代码验证的量。
4. 将完整建模推导（中文，公式用清晰的 LaTeX/Unicode）写入 {state.projectDir}/03-math.md。
本阶段只做纯数学建模与推导，不要运行代码、安装依赖或编写完整求解程序。
导师指导：{state.guidance}
完成后返回不超过 1500 字的中文摘要，说明最终采用的模型、关键公式/结论和需要代码验证的内容。`,
      store: 'summary',
    },
  },
}

export default {
  name: 'math-modeling-research-team',
  description: 'Static multi-agent research discussion: three proposers run in parallel each round, then a critic and a moderator in a bounded consensus loop.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    guidance: { type: 'string' },
    moderator: { type: 'json' },
    summary: { type: 'string' },
    stageStatus: { type: 'string' },
    issues: { type: 'array', element: { type: 'string' } },
  },
  returns: {
    stageStatus: { type: 'string', required: true },
    summary: { type: 'string', required: true },
    issues: { type: 'array', element: { type: 'string' }, required: true },
  },
  sharedWorkspace: '{state.projectDir}',
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  onError: { kind: 'abort' },
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['loop', 'finish'] },
    loop: { kind: 'loop', until: 'moderator.consensus==true', maxIter: 3, onExhausted: 'continue', body: ['round'] },
    round: { kind: 'sequence', nodes: ['proposals', 'critique', 'moderate'] },
    proposals: {
      kind: 'parallel',
      branches: [['proposeA'], ['proposeB'], ['proposeC']],
    },
    proposeA: {
      kind: 'agent',
      agent: 'proposerA',
      task: `你是提案人 A。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md；如果存在，也读取上一轮的 {state.projectDir}/02-research.md 和 {state.projectDir}/research/critique.md。本轮三位提案人并行写入 proposal-a/b/c.md，请不要读取本轮的其他提案文件，等 critic 汇总。
本轮任务：
1. 提出/修订一个可比较的建模方案，说明假设、变量、数据需求、求解路线和风险。
2. 回应上一轮主持人 issues：{state.moderator.issues}
3. 写入 {state.projectDir}/research/proposal-a.md（中文）。
本阶段只做方案讨论，不要运行代码、安装依赖或编写完整求解程序；数值实现留给 code 阶段。
导师指导：{state.guidance}
完成后返回不超过 700 字的中文摘要。`,
      store: 'proposalA',
    },
    proposeB: {
      kind: 'agent',
      agent: 'proposerB',
      task: `你是提案人 B。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md；如果存在，也读取上一轮的 {state.projectDir}/02-research.md 和 {state.projectDir}/research/critique.md。本轮三位提案人并行写入 proposal-a/b/c.md，请不要读取本轮的其他提案文件，也不要等待其他提案人完成。
本轮任务：
1. 提出与已有方案不同或互补的方案，指出已有方案的盲点，并给出论证。
2. 回应上一轮主持人 issues：{state.moderator.issues}
3. 写入 {state.projectDir}/research/proposal-b.md（中文）。
本阶段只做方案讨论，不要运行代码、安装依赖或编写完整求解程序；数值实现留给 code 阶段。
导师指导：{state.guidance}
完成后返回不超过 700 字的中文摘要。`,
      store: 'proposalB',
    },
    proposeC: {
      kind: 'agent',
      agent: 'proposerC',
      task: `你是提案人 C。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md；如果存在，也读取上一轮的 {state.projectDir}/02-research.md 和 {state.projectDir}/research/critique.md。本轮三位提案人并行写入 proposal-a/b/c.md，请不要读取本轮的其他提案文件，也不要等待其他提案人完成。
本轮任务：
1. 从数据可得性、计算可行性、可验证性和论文表达角度提出第三种方案或关键修正。
2. 回应上一轮主持人 issues：{state.moderator.issues}
3. 写入 {state.projectDir}/research/proposal-c.md（中文）。
本阶段只做方案讨论，不要运行代码、安装依赖或编写完整求解程序；数值实现留给 code 阶段。
导师指导：{state.guidance}
完成后返回不超过 700 字的中文摘要。`,
      store: 'proposalC',
    },
    critique: {
      kind: 'agent',
      agent: 'critic',
      task: `你是批判性审查员。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md、本轮 {state.projectDir}/research/proposal-a.md、proposal-b.md、proposal-c.md（如存在），以及上一轮讨论记录。
请逐项比较这些方案，找出假设、数据、可解性、计算复杂度和结论可靠性方面的问题；把完整 critique 写入 {state.projectDir}/research/critique.md（中文）。
本阶段只做方案讨论，不要运行代码、安装依赖或编写完整求解程序；数值实现留给 code 阶段。
导师指导：{state.guidance}
完成后返回不超过 800 字的中文摘要，列出最关键的分歧和必须解决的问题。`,
      store: 'critique',
    },
    moderate: {
      kind: 'agent',
      agent: 'moderator',
      task: `你是讨论主持人。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md、本轮 {state.projectDir}/research/proposal-a.md、proposal-b.md、proposal-c.md 和 critique.md，以及上一轮 {state.projectDir}/02-research.md（如存在）。
请判断讨论是否已经形成可执行的共识：
- 如果形成共识，写出最终推荐方案，并把完整方案写入 {state.projectDir}/02-research.md 和 {state.projectDir}/research/moderator.md；consensus=true。
- 如果仍有未解决的关键分歧，写入当前讨论纪要，并在 issues 中列出下一轮必须回答的问题；consensus=false。
只返回结构化结果：consensus、decision、issues、summary。不要跳过文件写入。
本阶段只做方案讨论，不要运行代码、安装依赖或编写完整求解程序；数值实现留给 code 阶段。
导师指导：{state.guidance}`,
      outputSchema: {
        type: 'object',
        properties: {
          consensus: { type: 'boolean' },
          decision: { type: 'string' },
          issues: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['consensus', 'decision', 'issues', 'summary'],
        additionalProperties: false,
      },
      store: 'moderator',
    },
    finish: {
      kind: 'code',
      run: "const m = state.moderator ?? {}; return { patch: { stageStatus: m.consensus===true ? 'passed' : 'maxIterations', summary: typeof m.summary==='string' ? m.summary : '', issues: Array.isArray(m.issues) ? m.issues : [] } }",
    },
  },
}

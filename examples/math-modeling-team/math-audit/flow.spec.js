export default {
  name: 'math-modeling-math-audit',
  description: 'Static modeler ↔ auditor audit loop for the mathematical model.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    guidance: { type: 'string' },
    modelSummary: { type: 'string' },
    audit: { type: 'json' },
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
    loop: { kind: 'loop', until: 'audit.ok==true', maxIter: 4, onExhausted: 'continue', body: ['modeler', 'auditor'] },
    modeler: {
      kind: 'agent',
      agent: 'modeler',
      task: `你是数学建模者。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、01-scout.md、02-research.md；如存在，请读取上一版 03-math.md 和 {state.projectDir}/03-audit.md。
上一轮审核 issues：{state.audit.issues}
本轮任务：
1. 明确假设、符号、变量、目标函数、约束、递推/微分/概率结构。
2. 给出关键推导/证明，说明可计算步骤和需要代码验证的量。
3. 将完整模型（中文，公式清晰）写入 {state.projectDir}/03-math.md。
如果上一轮审核指出了错误，要逐条修复并在 03-math.md 中体现。
本阶段不运行代码、不安装依赖。
导师指导：{state.guidance}
完成后返回不超过 1200 字的中文摘要。`,
      store: 'modelSummary',
    },
    auditor: {
      kind: 'agent',
      agent: 'auditor',
      task: `你是独立数学审核员。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、01-scout.md、02-research.md、03-math.md。
请检查：
1. 题目是否被完整回答，假设是否合理并明确；
2. 符号、定义、公式、推导/证明是否成立，是否存在边界或退化情形遗漏；
3. 模型是否可计算、是否给 code 阶段留下清晰任务。
把审核意见写入 {state.projectDir}/03-audit.md（中文）。本阶段只做数学审核，不要运行代码、安装依赖或编写完整求解程序。
只返回结构化结果：
- ok：没有影响结论的重大错误时为 true；
- issues：具体、可修复的问题列表；
- summary：不超过 800 字的审核摘要。
导师指导：{state.guidance}`,
      outputSchema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          issues: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['ok', 'issues', 'summary'],
        additionalProperties: false,
      },
      store: 'audit',
    },
    finish: {
      kind: 'code',
      run: "const a = state.audit ?? {}; return { patch: { stageStatus: a.ok===true ? 'passed' : 'maxIterations', summary: typeof a.summary==='string' ? a.summary : '', issues: Array.isArray(a.issues) ? a.issues : [] } }",
    },
  },
}

export default {
  name: 'math-modeling-paper-review',
  description: 'Static writer ↔ reviewer loop until the paper is accepted or the round cap is reached.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    guidance: { type: 'string' },
    draftSummary: { type: 'string' },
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
    loop: { kind: 'loop', until: "audit.verdict=='accept'", maxIter: 3, onExhausted: 'continue', body: ['write', 'review'] },
    write: {
      kind: 'agent',
      agent: 'writer',
      task: `你是论文写作者。项目目录：{state.projectDir}。请读取：
- problem.md、01-scout.md、02-research.md、03-math.md、04-code.md、solution/results.json
- 如果存在：paper/paper.md 和上一轮 paper/review-*.md
上一轮审稿 issues：{state.audit.issues}
本轮任务：
1. 写/修改完整中文论文 {state.projectDir}/paper/paper.md。
2. 至少包含摘要、问题重述、假设与符号、模型建立、求解算法/推导、结果与检验、模型评价/局限、参考文献（如使用外部资料）。
3. 逐项回应上一轮审稿 issues；不要编造数据或结果。
导师指导：{state.guidance}
完成后返回不超过 1000 字的中文摘要。`,
      store: 'draftSummary',
    },
    review: {
      kind: 'agent',
      agent: 'reviewer',
      task: `你是独立审稿人。项目目录：{state.projectDir}。请读取 problem.md、01-scout.md、02-research.md、03-math.md、04-code.md、solution/results.json 和 {state.projectDir}/paper/paper.md。
请检查题目覆盖、假设、数学推导、代码/结果一致性、论文结构与可复核性；把完整审稿意见写入 {state.projectDir}/paper/review-{loopIndex}.md（中文）。
不要重新运行大规模代码或安装依赖。只返回结构化结果：
- verdict：accept（可提交且无重大错误）/ revise（可修复）/ reject（根本问题）；
- issues：具体、可执行的修改项；
- summary：不超过 800 字的审稿摘要。
导师指导：{state.guidance}`,
      outputSchema: {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['accept', 'revise', 'reject'] },
          issues: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['verdict', 'issues', 'summary'],
        additionalProperties: false,
      },
      store: 'audit',
    },
    finish: {
      kind: 'code',
      run: "const a = state.audit ?? {}; return { patch: { stageStatus: a.verdict==='accept' ? 'passed' : 'maxIterations', summary: typeof a.summary==='string' ? a.summary : '', issues: Array.isArray(a.issues) ? a.issues : [] } }",
    },
  },
}

export default {
  name: 'math-modeling-review',
  description: 'Static capability: review the paper and write paper/review-<iteration>.md.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    iteration: { type: 'string', required: true },
    guidance: { type: 'string' },
    review: { type: 'json' },
  },
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  sharedWorkspace: '{state.projectDir}',
  onError: { kind: 'abort' },
  entry: 'main',
  nodes: {
    main: {
      kind: 'agent',
      agent: 'reviewer',
      task: `你负责数学建模项目的“论文审稿”阶段。
项目目录：{state.projectDir}。请读取：
- {state.projectDir}/problem.md
- {state.projectDir}/01-scout.md
- {state.projectDir}/02-research.md
- {state.projectDir}/03-math.md
- {state.projectDir}/04-code.md
- {state.projectDir}/solution/results.json
- {state.projectDir}/paper/paper.md
工作：
1. 检查题目每个子问题是否被回答，假设是否合理并说明，数学推导是否成立，代码/结果是否与模型一致，论文是否可复核、可提交。
2. 将完整审稿意见（中文）写入 {state.projectDir}/paper/review-{state.iteration}.md，包含优点、具体问题、必须修改项和建议修改项。
3. 只返回结构化结论：
   - accept：论文已达到可提交质量，且没有影响结论的重大错误；
   - revise：存在可修复的问题，需要回退到某个上游阶段或重写论文；
   - reject：模型、推导或结果存在根本问题，需要重做上游阶段。
   issues 必须是具体、可执行的问题列表。
审稿时不要重新运行大规模代码或安装依赖；基于现有论文、推导和结果文件判断。
导师指导：{state.guidance}`,
      outputSchema: {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['accept', 'revise', 'reject'] },
          issues: { type: 'array', items: { type: 'string' } },
        },
        required: ['verdict', 'issues'],
        additionalProperties: false,
      },
      store: 'review',
    },
  },
}

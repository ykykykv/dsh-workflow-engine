export default {
  name: 'math-modeling-scout-team',
  description: 'Static multi-agent scout: problem analyst → information researcher → synthesizer.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    guidance: { type: 'string' },
    problemSummary: { type: 'string' },
    infoSummary: { type: 'string' },
    summary: { type: 'string' },
  },
  sharedWorkspace: '{state.projectDir}',
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  onError: { kind: 'abort' },
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['analyze', 'research', 'synthesize'] },
    analyze: {
      kind: 'agent',
      agent: 'problemAnalyst',
      task: `你是题目分析员。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md。
1. 明确题目目标、已知条件、未知量、约束和最终需要提交的结果。
2. 提取数据、单位、变量候选、潜在假设和需要外部信息才能回答的问题。
3. 把分析写入 {state.projectDir}/scout/problem-analysis.md（中文）。
导师指导：{state.guidance}
完成后返回不超过 800 字的中文摘要。`,
      store: 'problemSummary',
    },
    research: {
      kind: 'agent',
      agent: 'infoResearcher',
      task: `你是信息检索员。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md 和 {state.projectDir}/scout/problem-analysis.md。
只有题目确实缺少外部数据/定义时才使用 web_search/web_fetch，最多 2 次必要查询；记录来源，禁止编造。将检索结果和未获取到的信息写入 {state.projectDir}/scout/info-research.md（中文）。
导师指导：{state.guidance}
完成后返回不超过 800 字的中文摘要。`,
      store: 'infoSummary',
    },
    synthesize: {
      kind: 'agent',
      agent: 'synthesizer',
      task: `你是调研汇总员。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/scout/problem-analysis.md 和 {state.projectDir}/scout/info-research.md。
把这些结果整合为完整的调研笔记 {state.projectDir}/01-scout.md（中文），明确区分事实、数据、假设、来源和缺失信息，并列出下一步建模建议。
导师指导：{state.guidance}
完成后返回不超过 1200 字的中文摘要。`,
      store: 'summary',
    },
  },
}

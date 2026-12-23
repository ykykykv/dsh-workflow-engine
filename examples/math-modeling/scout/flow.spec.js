export default {
  name: 'math-modeling-scout',
  description: 'Static capability: search/understand the problem and write 01-scout.md.',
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
      agent: 'scout',
      task: `你负责数学建模项目的“读懂题目 + 信息调研”阶段。
项目目录：{state.projectDir}。请先读取 {state.projectDir}/problem.md。
工作：
1. 用自己的话重述题目目标、已知条件、未知量、约束和要提交的结果。
2. 列出需要的数据、合理假设和潜在建模方向，区分事实、数据与假设。
3. 本题数据通常已足够；只有题目确实缺少外部数据/定义时才使用 web_search/web_fetch，最多做 2 次必要查询。记录标题、来源和日期，无法核实的内容要明确标注，禁止编造来源。
4. 将完整调研笔记（中文）写入 {state.projectDir}/01-scout.md。
不要运行代码、安装依赖或执行大规模计算。
导师指导：{state.guidance}
完成后只返回一段不超过 1500 字的中文摘要，说明题目要点、关键数据/来源和下一步建议。`,
      store: 'summary',
    },
  },
}

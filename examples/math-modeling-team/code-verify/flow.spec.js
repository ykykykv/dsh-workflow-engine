export default {
  name: 'math-modeling-code-verify',
  description: 'Static implementer → run → verifier loop for the computational solution.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    guidance: { type: 'string' },
    implementation: { type: 'string' },
    runOutput: { type: 'json' },
    audit: { type: 'json' },
    summary: { type: 'string' },
  },
  sharedWorkspace: '{state.projectDir}',
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  onError: { kind: 'abort' },
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['loop', 'finish'] },
    loop: { kind: 'loop', until: 'audit.ok==true', maxIter: 3, body: ['round'] },
    round: { kind: 'sequence', nodes: ['implement', 'run', 'verify'] },
    implement: {
      kind: 'agent',
      agent: 'implementer',
      task: `你是代码实现者。项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、01-scout.md、02-research.md、03-math.md。
上一轮验收 issues：{state.audit.issues}
本轮任务：
1. 在 {state.projectDir}/solution/solve.py 写出/修复可运行的 Python 3 程序，实现 03-math.md 的模型和算法。
2. 尽量只用标准库；输出关键数值到 {state.projectDir}/solution/results.json，并在 stdout 打印清晰摘要。
3. 根据上一轮 issues 修复代码；不要修改 paper/paper.md。
导师指导：{state.guidance}
完成后返回不超过 900 字的中文实现说明。`,
      store: 'implementation',
    },
    run: {
      kind: 'command',
      run: 'python',
      args: ['solution/solve.py'],
      cwd: '{state.projectDir}',
      env: { PYTHONIOENCODING: 'utf-8' },
      parse: 'text',
      timeoutMs: 300000,
      optional: true,
      store: 'runOutput',
    },
    verify: {
      kind: 'agent',
      agent: 'verifier',
      task: `你是代码验收员。项目目录：{state.projectDir}。请读取 {state.projectDir}/03-math.md、solution/solve.py、solution/results.json，并检查实际运行输出：
{state.runOutput}
请检查：
1. 代码是否实现数学模型，数值结果是否满足题目约束和基本 sanity check；
2. 是否可复现、是否处理了边界/失败情况。
把完整验收笔记写入 {state.projectDir}/04-code.md（中文）。只返回结构化结果：
- ok：计算正确且结果可信时为 true；
- issues：具体、可修复的问题列表；
- summary：不超过 800 字的验收摘要。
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
    finish: { kind: 'set', assign: { summary: '{audit.summary}' } },
  },
}

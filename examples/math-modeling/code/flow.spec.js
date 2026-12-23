export default {
  name: 'math-modeling-code',
  description: 'Static capability: implement and run the model, then validate and write 04-code.md.',
  state: {
    projectDir: { type: 'string', required: true, path: true },
    iteration: { type: 'string', required: true },
    guidance: { type: 'string' },
    implementation: { type: 'string' },
    runOutput: { type: 'string' },
    summary: { type: 'string' },
  },
  defaults: { timeoutMs: 600000, runTimeoutMs: 0 },
  sharedWorkspace: '{state.projectDir}',
  onError: { kind: 'abort' },
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['implement', 'run', 'verify'] },
    implement: {
      kind: 'agent',
      agent: 'implementer',
      task: `你负责数学建模项目的“代码实现与求解”阶段。
项目目录：{state.projectDir}。请读取 {state.projectDir}/problem.md、{state.projectDir}/01-scout.md、{state.projectDir}/02-research.md 和 {state.projectDir}/03-math.md。
工作：
1. 编写一个可运行的 Python 3 脚本 {state.projectDir}/solution/solve.py，实现 03-math.md 中的模型/算法并完成题目要求的计算。
2. 脚本应尽量只使用 Python 标准库；只有确认环境中存在时才使用 numpy/scipy/matplotlib 等库。不要访问网络。
3. 将关键数值结果、校验量和必要的表格/图形数据写入 {state.projectDir}/solution/results.json，并在 stdout 打印清晰的摘要。
4. 不要自行执行 shell/Python；写好后由引擎的下一步命令节点运行。
5. 不要修改 paper/paper.md；如果需要图表，可把数据或图片放在 solution/ 下。
导师指导：{state.guidance}
完成后返回不超过 1200 字的中文实现说明，列出运行命令、结果和已知问题。`,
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
      sandbox: 'workspace-write',
      store: 'runOutput',
    },
    verify: {
      kind: 'agent',
      agent: 'verifier',
      task: `你负责数学建模项目的“代码结果验收”阶段。
项目目录：{state.projectDir}。请读取 {state.projectDir}/03-math.md、{state.projectDir}/solution/solve.py、{state.projectDir}/solution/results.json，并检查下面的实际运行输出。
实际运行输出：
{state.runOutput}
工作：
1. 检查求解程序是否实现了数学模型，结果是否满足题目约束和基本 sanity check。
2. 指出任何错误、数值不稳定、缺失结果或与数学推导不一致之处。
3. 将验收笔记（中文）写入 {state.projectDir}/04-code.md；不要修改 paper/paper.md，也不要擅自改写论文。
导师指导：{state.guidance}
完成后返回不超过 1200 字的中文摘要，说明程序是否成功、关键结果和待修复问题。`,
      store: 'summary',
    },
  },
}

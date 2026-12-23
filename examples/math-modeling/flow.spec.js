// math-modeling: one advisor drives a static cast of capability subflows
// (scout → research → math → code → write → review) and loops on review.
export default {
  name: 'math-modeling',
  description: 'Advisor-led math modeling team with static capability subflows and an advisor decision loop. Input contract: input.problem (required string), input.projectDir (required path).',
  state: {
    problem: { type: 'string', required: true },
    projectDir: { type: 'string', required: true, path: true },
    prepared: { type: 'json' },
    done: { type: 'boolean' },
    status: { type: 'string' },
    advisor: { type: 'json' },
    scoutResult: { type: 'json' },
    researchResult: { type: 'json' },
    mathResult: { type: 'json' },
    codeResult: { type: 'json' },
    writeResult: { type: 'json' },
    reviewResult: { type: 'json' },
  },
  defaults: { timeoutMs: 600000, runTimeoutMs: 3600000 },
  sharedWorkspace: '{state.projectDir}',
  onError: { kind: 'abort' },
  outputs: ['{state.projectDir}/paper/paper.md'],
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['prepare', 'init', 'loop', 'outcome'] },
    prepare: {
      kind: 'command',
      run: process.execPath,
      args: ['./tools/prepare.mjs'],
      dependencies: ['./tools/prepare.mjs'],
      env: {
        WFE_PROJECT: '{state.projectDir}',
        WFE_PROBLEM: '{state.problem}',
      },
      store: 'prepared',
    },
    init: { kind: 'set', assign: { done: 'false', status: 'running' } },
    loop: { kind: 'loop', until: 'done==true', maxIter: 20, body: ['advise'] },
    advise: {
      kind: 'decision',
      agent: 'advisor',
      task: `你是数学建模团队的导师。项目目录：{state.projectDir}。
题目文本保存在 {state.projectDir}/problem.md。请不要只凭记忆判断产物，必要时用文件读取工具检查项目目录里的实际文件。

当前循环序号：{loopIndex}
已有阶段结果：
- scout (iteration {state.scoutResult.iteration}): {state.scoutResult.summary}
- research (iteration {state.researchResult.iteration}): {state.researchResult.summary}
- math (iteration {state.mathResult.iteration}): {state.mathResult.summary}
- code (iteration {state.codeResult.iteration}): {state.codeResult.summary}
- write (iteration {state.writeResult.iteration}): {state.writeResult.summary}
- review (iteration {state.reviewResult.iteration}): verdict={state.reviewResult.review.verdict}, issues={state.reviewResult.review.issues}

你必须从以下 action 中选择一个：
scout（信息搜索/读懂题目）、research（讨论研究方案）、math（纯数学建模与推导）、code（代码实现/求解/校验）、write（写论文）、review（审核论文）、stop（确认完成）。

决策规则（按顺序检查）：
1. scout 结果不存在：选择 scout。
2. research 结果不存在，或 scout 的 iteration 比 research 新：选择 research。
3. math 结果不存在，或 research 的 iteration 比 math 新：选择 math。
4. code 结果不存在，或 math 的 iteration 比 code 新：选择 code。
5. write 结果不存在，或 code 的 iteration 比 write 新：选择 write。
6. review 结果不存在，或 write 的 iteration 比 review 新：选择 review。
7. review 的 verdict 是 accept：选择 stop。
8. 否则 review 要求修改：根据 issues 选择最上游需要修改的阶段（scout/research/math/code/write 中合适的一个）；不要选择 stop。被选阶段完成后，后续阶段应按上面的规则继续。

返回：
- action：上述选项之一；
- reason：你的判断依据；
- guidance：给下一阶段的具体指令，尤其要概括审稿意见中需要修复的问题。

指导原则：给下一阶段的指导要精炼（不超过 600 字）。scout/research/math 阶段不做大规模数值计算、不安装依赖、不实现求解程序；数值实现和运行统一留给 code 阶段。`,
      outputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['scout', 'research', 'math', 'code', 'write', 'review', 'stop'] },
          reason: { type: 'string' },
          guidance: { type: 'string' },
        },
        required: ['action', 'reason', 'guidance'],
        additionalProperties: false,
      },
      store: 'advisor',
      routeField: 'action',
      cases: {
        scout: 'scoutCall',
        research: 'researchCall',
        math: 'mathCall',
        code: 'codeCall',
        write: 'writeCall',
        review: 'reviewCall',
        stop: 'finish',
      },
      default: 'finish',
    },
    scoutCall: {
      kind: 'flow', flow: './scout',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'scoutResult',
    },
    researchCall: {
      kind: 'flow', flow: './research',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'researchResult',
    },
    mathCall: {
      kind: 'flow', flow: './math',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'mathResult',
    },
    codeCall: {
      kind: 'flow', flow: './code',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'codeResult',
    },
    writeCall: {
      kind: 'flow', flow: './write',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'writeResult',
    },
    reviewCall: {
      kind: 'flow', flow: './review',
      input: { projectDir: '{state.projectDir}', iteration: '{loopIndex}', guidance: '{state.advisor.guidance}' },
      store: 'reviewResult',
    },
    finish: { kind: 'set', assign: { done: 'true' } },
    outcome: { kind: 'branch', if: 'done==true', then: 'completed', else: 'incomplete' },
    completed: { kind: 'set', assign: { status: 'completed' } },
    incomplete: { kind: 'set', assign: { status: 'incomplete' } },
  },
}

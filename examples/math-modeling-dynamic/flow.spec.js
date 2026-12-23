// Dynamic supervisor over the rich static team capability flows. Each stage
// owns its internal multi-agent discussion/audit loop; the advisor only
// chooses stage-level actions and guidance.
export default {
  name: 'math-modeling-dynamic',
  description: 'Advisor-controlled math modeling team built from multi-agent static capability flows. Input: input.problem (required string), input.projectDir (required path).',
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
    paperResult: { type: 'json' },
  },
  returns: {
    status: { type: 'string', required: true },
  },
  sharedWorkspace: '{state.projectDir}',
  defaults: { timeoutMs: 600000, runTimeoutMs: 3600000 },
  onError: { kind: 'abort' },
  outputs: ['{state.projectDir}/paper/paper.md'],
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['prepare', 'init', 'loop', 'outcome'] },
    prepare: {
      kind: 'command',
      run: process.execPath,
      args: ['../math-modeling-team/tools/prepare.mjs'],
      dependencies: ['../math-modeling-team/tools/prepare.mjs'],
      env: {
        WFE_PROJECT: '{state.projectDir}',
        WFE_PROBLEM: '{state.problem}',
      },
      store: 'prepared',
    },
    init: { kind: 'set', assign: { done: 'false', status: 'running' } },
    loop: { kind: 'loop', until: 'done==true', maxIter: 12, body: ['advise'] },
    advise: {
      kind: 'decision',
      agent: 'advisor',
      task: `你是数学建模团队的导师，只做阶段级调度。项目目录：{state.projectDir}。
你可以读取项目目录里的实际产物，但不能只凭记忆判断完成情况。

已有阶段结果：
    - scout: status={state.scoutResult.stageStatus}, summary={state.scoutResult.summary}, issues={state.scoutResult.issues}
    - research: status={state.researchResult.stageStatus}, summary={state.researchResult.summary}, issues={state.researchResult.issues}
    - math: status={state.mathResult.stageStatus}, summary={state.mathResult.summary}, issues={state.mathResult.issues}
    - code: status={state.codeResult.stageStatus}, summary={state.codeResult.summary}, issues={state.codeResult.issues}
    - paper: status={state.paperResult.stageStatus}, summary={state.paperResult.summary}, issues={state.paperResult.issues}

每个能力流程内部已经包含多 agent 讨论/审核循环。你只选择阶段级 action：
scout（题目分析/检索/汇总）、research（方案讨论）、math（建模/数学审核）、code（实现/运行/验收）、paper（写作/审稿）、stop。

决策规则（按顺序）：
1. scout 结果不存在：选择 scout。
2. research 结果不存在：选择 research。
3. math 结果不存在：选择 math。
4. code 结果不存在：选择 code。
5. paper 结果不存在：选择 paper。
6. 如果 paper 的 stageStatus 是 passed，且 scout/research/math/code 的 stageStatus 都是 passed：选择 stop。
7. 否则选择最上游 stageStatus 不是 passed（或缺失）的阶段。只在该阶段内部的能力流程返回失败/达到上限时重新调用它。

给下一阶段的 guidance 要精炼（不超过 600 字），包含需要修复的具体问题；不要要求 research/math 阶段编写或运行大规模代码。
返回 action、reason、guidance。`,
      outputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['scout', 'research', 'math', 'code', 'paper', 'stop'] },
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
        paper: 'paperCall',
        stop: 'finish',
      },
      default: 'finish',
    },
    scoutCall: {
      kind: 'flow', flow: '../math-modeling-team/scout',
      input: { projectDir: '{state.projectDir}', guidance: '{state.advisor.guidance}' },
      store: 'scoutResult',
    },
    researchCall: {
      kind: 'flow', flow: '../math-modeling-team/research-team',
      input: { projectDir: '{state.projectDir}', guidance: '{state.advisor.guidance}' },
      store: 'researchResult',
    },
    mathCall: {
      kind: 'flow', flow: '../math-modeling-team/math-audit',
      input: { projectDir: '{state.projectDir}', guidance: '{state.advisor.guidance}' },
      store: 'mathResult',
    },
    codeCall: {
      kind: 'flow', flow: '../math-modeling-team/code-verify',
      input: { projectDir: '{state.projectDir}', guidance: '{state.advisor.guidance}' },
      store: 'codeResult',
    },
    paperCall: {
      kind: 'flow', flow: '../math-modeling-team/paper-review',
      input: { projectDir: '{state.projectDir}', guidance: '{state.advisor.guidance}' },
      store: 'paperResult',
    },
    finish: { kind: 'set', assign: { done: 'true' } },
    outcome: { kind: 'branch', if: 'done==true', then: 'completed', else: 'incomplete' },
    completed: { kind: 'set', assign: { status: 'completed' } },
    incomplete: { kind: 'set', assign: { status: 'incomplete' } },
  },
}

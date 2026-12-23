// Fully static top-level pipeline: no advisor, fixed stage order, internal
// team loops enforce collaboration and audits inside each capability flow.
export default {
  name: 'math-modeling-static',
  description: 'Fully static math modeling team pipeline using shared multi-agent capability flows. Input: input.problem (required string), input.projectDir (required path).',
  state: {
    problem: { type: 'string', required: true },
    projectDir: { type: 'string', required: true, path: true },
    prepared: { type: 'json' },
    scoutResult: { type: 'json' },
    researchResult: { type: 'json' },
    mathResult: { type: 'json' },
    codeResult: { type: 'json' },
    paperResult: { type: 'json' },
    status: { type: 'string' },
  },
  returns: {
    status: { type: 'string', required: true },
  },
  defaults: { timeoutMs: 600000, runTimeoutMs: 3600000 },
  sharedWorkspace: '{state.projectDir}',
  onError: { kind: 'abort' },
  outputs: ['{state.projectDir}/paper/paper.md'],
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['prepare', 'scoutRun', 'researchRun', 'mathRun', 'codeRun', 'paperRun', 'gate'] },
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
    scoutRun: {
      kind: 'flow', flow: '../math-modeling-team/scout',
      input: { projectDir: '{state.projectDir}' },
      store: 'scoutResult',
    },
    researchRun: {
      kind: 'flow', flow: '../math-modeling-team/research-team',
      input: { projectDir: '{state.projectDir}' },
      store: 'researchResult',
    },
    mathRun: {
      kind: 'flow', flow: '../math-modeling-team/math-audit',
      input: { projectDir: '{state.projectDir}' },
      store: 'mathResult',
    },
    codeRun: {
      kind: 'flow', flow: '../math-modeling-team/code-verify',
      input: { projectDir: '{state.projectDir}' },
      store: 'codeResult',
    },
    paperRun: {
      kind: 'flow', flow: '../math-modeling-team/paper-review',
      input: { projectDir: '{state.projectDir}' },
      store: 'paperResult',
    },
    gate: {
      kind: 'branch',
      if: "scoutResult.stageStatus=='passed' && researchResult.stageStatus=='passed' && mathResult.stageStatus=='passed' && codeResult.stageStatus=='passed' && paperResult.stageStatus=='passed'",
      then: 'completed',
      else: 'incomplete',
    },
    completed: { kind: 'set', assign: { status: 'completed' } },
    incomplete: { kind: 'set', assign: { status: 'incomplete' } },
  },
}

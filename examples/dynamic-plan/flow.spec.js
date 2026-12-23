// dynamic-plan: an agent generates a plan as data; a static map/branch skeleton
// executes each step against one of two static subflows.
export default {
  name: 'dynamic-plan',
  description: 'Static execution skeleton + agent-generated plan data. Input contract: input.goal (required string).',
  state: {
    goal: { type: 'string', required: true },
    plan: { type: 'json' },
    inspectResult: { type: 'json' },
    summaryResult: { type: 'json' },
    done: { type: 'string' },
  },
  defaults: { timeoutMs: 120000, runTimeoutMs: 600000 },
  onError: { kind: 'abort' },
  entry: 'start',
  nodes: {
    start: { kind: 'sequence', nodes: ['planner', 'normalizePlan', 'runPlan', 'finish'] },
    planner: {
      kind: 'agent',
      agent: 'planner',
      task: 'Goal: {state.goal}\n\nReturn a plan with exactly two steps: one action "inspect" and one action "summarize", in the order you think best. Give each step a short concrete note.',
      outputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['inspect', 'summarize'] },
                note: { type: 'string' },
              },
              required: ['action', 'note'],
            },
          },
        },
        required: ['steps'],
      },
      store: 'plan',
    },
    normalizePlan: { kind: 'code', run: { module: './code/normalize.mjs' } },
    runPlan: {
      kind: 'map',
      items: 'plan.steps',
      as: 'step',
      forEach: [
        { kind: 'branch', if: "step.action=='inspect'", then: 'inspectCall', else: 'summarizeCall' },
      ],
    },
    inspectCall: { kind: 'flow', flow: './inspect', input: { note: '{step.note}' }, store: 'inspectResult' },
    summarizeCall: { kind: 'flow', flow: './summarize', input: { note: '{step.note}' }, store: 'summaryResult' },
    finish: { kind: 'set', assign: { done: 'yes' } },
  },
}

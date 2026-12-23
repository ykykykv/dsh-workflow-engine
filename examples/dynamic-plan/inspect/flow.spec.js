export default {
  name: 'dynamic-plan-inspect',
  description: 'Static inspect capability: run a local dependency with the step note.',
  state: {
    note: { type: 'string' },
    report: { type: 'json' },
  },
  defaults: { timeoutMs: 30000, runTimeoutMs: 60000 },
  onError: { kind: 'abort' },
  entry: 'main',
  nodes: {
    main: {
      kind: 'command',
      run: process.execPath,
      args: ['./tools/scan.mjs', '{state.note}'],
      dependencies: ['./tools/scan.mjs'],
      store: 'report',
    },
  },
}

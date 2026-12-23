export default {
  name: 'dynamic-supervisor-inspect',
  description: 'Static inspect capability implemented with a code module and helper import.',
  state: {
    note: { type: 'string' },
    report: { type: 'json' },
  },
  defaults: { timeoutMs: 30000, runTimeoutMs: 60000 },
  onError: { kind: 'abort' },
  entry: 'main',
  nodes: {
    main: { kind: 'code', run: { module: './code/inspect.mjs' }, store: 'report' },
  },
}

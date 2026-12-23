export default {
  name: 'dynamic-supervisor-summarize',
  description: 'Static summarize capability implemented with a code module and helper import.',
  state: {
    note: { type: 'string' },
    summary: { type: 'json' },
  },
  defaults: { timeoutMs: 30000, runTimeoutMs: 60000 },
  onError: { kind: 'abort' },
  entry: 'main',
  nodes: {
    main: { kind: 'code', run: { module: './code/summarize.mjs' }, store: 'summary' },
  },
}

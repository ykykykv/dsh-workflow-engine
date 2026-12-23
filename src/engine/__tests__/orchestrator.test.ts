import { describe, expect, it } from 'vitest'
import { runOrchestrator, type OrchestratorHooks } from '../orchestrator.ts'
import { defaultReaders } from '../readers.ts'
import type { AgentConfig, FlowSpec } from '../../types.ts'

const agents: Record<string, AgentConfig> = {
  worker: { id: 'worker', persona: 'p', model: { provider: 'deepseek-official', model: 'm' }, memory: 'none' },
}

function makeHooks(over: Partial<OrchestratorHooks> = {}): OrchestratorHooks {
  return {
    runAgent: async () => ({ ok: true, store: undefined, value: undefined }),
    emit: () => {},
    checkpoint: () => {},
    onPhase: () => {},
    isCancelled: () => false,
    now: () => 0,
    runTimeoutMs: () => 0,
    readers: defaultReaders(),
    ...over,
  }
}

describe('orchestrator', () => {
  it('runs a sequence of set nodes', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'sequence', nodes: ['a', 'b'] }, a: { kind: 'set', assign: { x: '1' } }, b: { kind: 'set', assign: { y: '{state.x}2' } } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('completed')
    expect(r.lastNodeId).toBe('b')
  })

  it('applies a code node patch and value', async () => {
    const spec: FlowSpec = {
      name: 'code', state: { total: { type: 'number' }, label: { type: 'string' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['compute'] },
        compute: { kind: 'code', run: 'return {}', store: 'total' },
      },
    }
    const seen: unknown[] = []
    const hooks = makeHooks({
      runCode: async (_node, env) => {
        seen.push(env.state)
        return { ok: true, patch: { label: 'seven' }, value: 7 }
      },
    })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('completed')
    expect(r.state['total']).toBe(7)
    expect(r.state['label']).toBe('seven')
    expect(seen.length).toBe(1)
  })

  it('maps code fail/throw to failed/error and honors continue', async () => {
    const spec: FlowSpec = {
      name: 'code-fail', state: { out: { type: 'json' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['bad'] },
        bad: { kind: 'code', run: 'fail("nope")', onError: { kind: 'continue', store: 'out' } },
      },
    }
    const recovered = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runCode: async () => ({ ok: false, error: 'nope' }),
    }))
    expect(recovered.stopReason).toBe('completed')
    expect(recovered.state['out']).toEqual({ error: 'nope' })

    const fatal = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runCode: async () => ({ ok: false, fatal: true, error: 'nope' }),
    }))
    expect(fatal.stopReason).toBe('failed')

    const errored = await runOrchestrator(
      { ...spec, nodes: { main: { kind: 'code', run: 'x', onError: { kind: 'abort' } } } },
      agents, {}, 'main',
      makeHooks({ runCode: async () => ({ ok: false, error: 'boom' }) }),
    )
    expect(errored.stopReason).toBe('error')
  })

  it('supports break from a code node inside a loop', async () => {
    const spec: FlowSpec = {
      name: 'code-break', state: {},
      entry: 'main',
      nodes: {
        main: { kind: 'loop', maxIter: 5, body: ['step'] },
        step: { kind: 'code', run: 'return {}' },
      },
    }
    let calls = 0
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runCode: async () => { calls++; return calls >= 2 ? { ok: true, signal: 'break' } : { ok: true } },
    }))
    expect(r.stopReason).toBe('completed')
    expect(calls).toBe(2)
  })

  it('runs command nodes through the injected executor', async () => {
    const spec: FlowSpec = {
      name: 'command', state: { out: { type: 'json' } },
      entry: 'main',
      nodes: { main: { kind: 'command', run: 'echo', store: 'out' } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runCommand: async () => ({ ok: true, value: { n: 7 } }),
    }))
    expect(r.stopReason).toBe('completed')
    expect(r.state['out']).toEqual({ n: 7 })

    const missing = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(missing.stopReason).toBe('error')
    expect(missing.error?.message).toContain('command nodes are not supported')

    let calls = 0
    const retrySpec: FlowSpec = {
      ...spec,
      nodes: { main: { kind: 'command', run: 'echo', store: 'out', onError: { kind: 'retry', max: 1 } } },
    }
    const retried = await runOrchestrator(retrySpec, agents, {}, 'main', makeHooks({
      runCommand: async () => { calls++; return calls === 1 ? { ok: false, error: 'first' } : { ok: true, value: { n: 8 } } },
    }))
    expect(retried.stopReason).toBe('completed')
    expect(calls).toBe(2)
    expect(retried.state['out']).toEqual({ n: 8 })
  })

  it('records a command failure per onError continue', async () => {
    const spec: FlowSpec = {
      name: 'command-continue', state: { out: { type: 'json' } },
      entry: 'main',
      nodes: { main: { kind: 'command', run: 'echo', store: 'out', onError: { kind: 'continue', store: 'out' } } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runCommand: async () => ({ ok: false, error: 'bad' }),
    }))
    expect(r.stopReason).toBe('completed')
    expect(r.state['out']).toEqual({ error: 'bad' })
  })

  it('skips a node whose when predicate is false and tolerates optional failures', async () => {
    const spec: FlowSpec = {
      name: 'guards', state: { out: { type: 'json' }, skipped: { type: 'string' }, done: { type: 'string' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['skip', 'opt', 'done'] },
        skip: { kind: 'agent', agent: 'worker', task: 'never', store: 'skipped', when: 'go==true' },
        opt: { kind: 'code', run: 'x', store: 'out', optional: true },
        done: { kind: 'set', assign: { done: 'yes' } },
      },
    }
    let agentCalls = 0
    const r = await runOrchestrator(spec, agents, { go: false }, 'main', makeHooks({
      runAgent: async () => { agentCalls++; return { ok: true, store: 'skipped', value: 'ran' } },
      runCode: async () => ({ ok: false, error: 'boom' }),
    }))
    expect(r.stopReason).toBe('completed')
    expect(agentCalls).toBe(0)
    expect(r.state['skipped']).toBeUndefined()
    expect(r.state['out']).toEqual({ error: 'boom' })
    expect(r.state['done']).toBe('yes')
  })

  it('runs subflow nodes through the hook, storing or merging child state', async () => {
    const spec: FlowSpec = {
      name: 'subflow', state: { out: { type: 'json' }, x: { type: 'number' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['call', 'inherit'] },
        call: { kind: 'flow', flow: 'child', input: { n: 1 }, store: 'out' },
        inherit: { kind: 'flow', flow: 'child', inheritState: true },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runSubflow: async () => ({ ok: true, state: { n: 2, x: 9 } }),
    }))
    expect(r.stopReason).toBe('completed')
    expect(r.state['out']).toEqual({ n: 2, x: 9 })
    expect(r.state['x']).toBe(9)

    const missing = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(missing.stopReason).toBe('error')
    expect(missing.error?.message).toContain('flow nodes are not supported')
  })

  it('pauses at the next checkpoint when the hook reports a run pause', async () => {
    const spec: FlowSpec = {
      name: 'pause-hook', state: { x: { type: 'number' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['a', 'b'] },
        a: { kind: 'set', assign: { x: '1' } },
        b: { kind: 'set', assign: { x: '2' } },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({ isRunPaused: () => true }))
    expect(r.stopReason).toBe('paused')
    expect(r.state['x']).toBe(1)
  })

  it('applies onError/optional to a decision routing failure', async () => {
    const spec: FlowSpec = {
      name: 'decision-route-fail', state: { out: { type: 'json' }, done: { type: 'string' } },
      entry: 'main',
      nodes: {
        main: {
          kind: 'decision', agent: 'worker', task: 'go', outputSchema: { type: 'object' },
          store: 'out', routeField: 'k', cases: { x: 'next' }, optional: true,
        },
        next: { kind: 'set', assign: { done: 'yes' } },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runAgent: async (node) => ({ ok: true, store: (node as { store?: string }).store, value: { k: 'y' } }),
    }))
    expect(r.stopReason).toBe('completed')
    expect((r.state['out'] as { error?: string }).error).toContain('no case matches')
  })

  it('rejects a code node when the runtime has no executor', async () => {
    const spec: FlowSpec = {
      name: 'no-code', state: {},
      entry: 'main',
      nodes: { main: { kind: 'code', run: 'return {}' } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('error')
    expect(r.error?.message).toContain('code nodes are not supported')
  })

  it('restores map item/loopIndex/as context across a pause and resume', async () => {
    const spec: FlowSpec = {
      name: 'resume-map', state: { items: { type: 'array' } },
      entry: 'main',
      nodes: {
        main: { kind: 'map', items: 'items', as: 'work', forEach: ['step'] },
        step: { kind: 'agent', agent: 'worker', task: 'task:{work}:{item}:{loopIndex}', store: 'out' },
      },
    }
    const firstTasks: string[] = []
    let tick = 0
    const first = await runOrchestrator(spec, agents, { items: ['alpha', 'beta'] }, 'main', makeHooks({
      runAgent: async (_node, task) => { firstTasks.push(task); return { ok: true, store: 'out', value: 'v' } },
      now: () => tick++ * 100,
      runTimeoutMs: () => 50,
    }))
    expect(first.stopReason).toBe('paused')
    expect(firstTasks).toEqual(['task:alpha:alpha:0'])

    const secondTasks: string[] = []
    const second = await runOrchestrator(spec, agents, first.state, 'main', makeHooks({
      runAgent: async (_node, task) => { secondTasks.push(task); return { ok: true, store: 'out', value: 'v' } },
      now: () => 1_000,
      runTimeoutMs: () => 10_000,
    }), { lastNodeId: first.lastNodeId, stack: first.stack })
    expect(second.stopReason).toBe('completed')
    expect(secondTasks).toEqual(['task:beta:beta:1'])
  })

  it('scopes loopIndex to the enclosing loop after a nested loop ends', async () => {
    const spec: FlowSpec = {
      name: 'nested-loop', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'loop', maxIter: 2, body: [
            { kind: 'loop', maxIter: 2, body: [{ kind: 'agent', agent: 'worker', task: 'inner:{loopIndex}', store: 'out' }] },
            { kind: 'agent', agent: 'worker', task: 'outer:{loopIndex}', store: 'out' },
          ],
        },
      },
    }
    const tasks: string[] = []
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runAgent: async (_node, task) => { tasks.push(task); return { ok: true, store: 'out', value: 'v' } },
    }))
    expect(r.stopReason).toBe('completed')
    expect(tasks).toEqual(['inner:1', 'inner:2', 'outer:1', 'inner:1', 'inner:2', 'outer:2'])
  })

  it('routes decisions inside parallel branches without touching the main stack', async () => {
    const spec: FlowSpec = {
      name: 'parallel-decision', state: { a: { type: 'string' }, b: { type: 'string' }, done: { type: 'string' }, rA: { type: 'json' }, rB: { type: 'json' } },
      entry: 'main',
      nodes: {
        main: { kind: 'sequence', nodes: ['p', 'after'] },
        p: {
          kind: 'parallel',
          branches: [['decA'], ['decB']],
        },
        decA: {
          kind: 'decision', agent: 'worker', task: 'route A',
          outputSchema: { type: 'object', properties: { k: { type: 'string' } } },
          store: 'rA', routeField: 'k',
          cases: { x: 'setA' },
        },
        decB: {
          kind: 'decision', agent: 'worker', task: 'route B',
          outputSchema: { type: 'object', properties: { k: { type: 'string' } } },
          store: 'rB', routeField: 'k',
          cases: { x: 'setB' },
        },
        setA: { kind: 'set', assign: { a: '1' } },
        setB: { kind: 'set', assign: { b: '1' } },
        after: { kind: 'set', assign: { done: 'yes' } },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runAgent: async (node) => ({ ok: true, store: (node as { store?: string }).store, value: { k: 'x' } }),
    }))
    expect(r.stopReason).toBe('completed')
    expect(r.state).toEqual({ rA: { k: 'x' }, rB: { k: 'x' }, a: 1, b: 1, done: 'yes' })
  })

  it('exposes enclosing map variables to parallel branches', async () => {
    const spec: FlowSpec = {
      name: 'parallel-in-map', state: { items: { type: 'array' } },
      entry: 'main',
      nodes: {
        main: { kind: 'map', items: 'items', as: 'work', forEach: ['p'] },
        p: {
          kind: 'parallel',
          branches: [
            [{ kind: 'code', run: 'return {}' }],
            [{ kind: 'code', run: 'return {}' }],
          ],
        },
      },
    }
    const seen: unknown[] = []
    const r = await runOrchestrator(spec, agents, { items: ['x', 'y'] }, 'main', makeHooks({
      runCode: async (_node, env) => { seen.push([env.work, env.item, env.loopIndex]); return { ok: true } },
    }))
    expect(r.stopReason).toBe('completed')
    expect(seen).toEqual([['x', 'x', 0], ['x', 'x', 0], ['y', 'y', 1], ['y', 'y', 1]])
  })

  it('executes a loop with break', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        halt: { kind: 'break' },
        main: {
          kind: 'loop', maxIter: 10,
          body: [
            { kind: 'agent', agent: 'worker', task: 'guess', outputSchema: {}, store: 'correct' },
            { kind: 'branch', if: 'correct==true', then: 'halt' },
          ],
        },
      },
    }
    let calls = 0
    const hooks = makeHooks({
      runAgent: async () => { calls++; return { ok: true, store: 'correct', value: calls >= 3 } },
    })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('completed')
    expect(calls).toBe(3)
  })

  it('honors loop until and maxIter cap', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: { kind: 'loop', until: 'done==true', maxIter: 5, body: [{ kind: 'set', assign: { n: '{len(counts)}' } }, { kind: 'push', into: 'counts', value: { v: '1' } }] },
      },
    }
    const r = await runOrchestrator(spec, agents, { counts: [] }, 'main', makeHooks())
    expect(r.stopReason).toBe('completed')
  })

  it('fails when a loop is exhausted with onExhausted=fail', async () => {
    const spec: FlowSpec = {
      name: 'exhaust', state: {}, entry: 'main',
      nodes: { main: { kind: 'loop', maxIter: 1, until: 'done==true', onExhausted: 'fail', body: [{ kind: 'set', assign: { seen: '1' } }] } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('failed')
    expect(r.error?.message).toMatch(/exhausted/)
  })

  it('stops on a fatal agent outcome without retrying or applying onError', async () => {
    const spec: FlowSpec = {
      name: 'fatal-agent', state: {}, entry: 'main',
      nodes: { main: { kind: 'agent', agent: 'worker', task: 'hi', onError: { kind: 'continue', store: 'err' } } },
    }
    let calls = 0
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runAgent: async () => { calls++; return { ok: false, error: 'token budget exceeded', fatal: true } },
    }))
    expect(r.stopReason).toBe('failed')
    expect(calls).toBe(1)
    expect(r.error?.message).toMatch(/token budget/)
    expect(r.error?.node).toBe('main')
  })

  it('propagates a fatal parallel branch failure instead of reporting completion', async () => {
    const spec: FlowSpec = {
      name: 'fatal-parallel', state: {}, entry: 'main',
      nodes: {
        main: { kind: 'parallel', branches: [['a']] },
        a: { kind: 'agent', agent: 'worker', task: 'hi' },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runAgent: async () => ({ ok: false, error: 'token budget exceeded', fatal: true }),
    }))
    expect(r.stopReason).toBe('failed')
    expect(r.error?.message).toMatch(/token budget/)
    expect(r.error?.node).toBe('a')
  })

  it('runs a map with item scope and push accumulation', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'map', items: 'todos', as: 't',
          forEach: [{ kind: 'push', into: 'results', value: { task: '{item.t}', upper: '{item.t}' } }],
        },
      },
    }
    const r = await runOrchestrator(spec, agents, { todos: ['a', 'b', 'c'], results: [] }, 'main', makeHooks())
    expect(r.stopReason).toBe('completed')
  })

  it('runs parallel branches writing distinct keys', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'parallel',
          branches: [
            [{ kind: 'agent', agent: 'worker', task: 'pro', store: 'pro' }],
            [{ kind: 'agent', agent: 'worker', task: 'con', store: 'con' }],
          ],
        },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('completed')
    expect(r.lastNodeId).toBe('main')
  })

  it('writes a placeholder on onError continue (G4)', async () => {
    const spec: FlowSpec = {
      name: 's', state: {}, onError: { kind: 'continue' },
      entry: 'main',
      nodes: { main: { kind: 'agent', agent: 'worker', task: 't', store: 'out' } },
    }
    const hooks = makeHooks({ runAgent: async () => ({ ok: false, store: 'out', error: 'boom' }) })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('completed')
  })

  it('jumps via onError goto', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: { kind: 'agent', agent: 'worker', task: 't', store: 'out', onError: { kind: 'goto', node: 'fallback' } },
        fallback: { kind: 'set', assign: { out: 'fallback' } },
      },
    }
    const hooks = makeHooks({ runAgent: async () => ({ ok: false, store: 'out', error: 'boom' }) })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('completed')
    expect(r.lastNodeId).toBe('fallback')
  })

  it('returns error when onError is abort', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'agent', agent: 'worker', task: 't', store: 'out' } },
    }
    const hooks = makeHooks({ runAgent: async () => ({ ok: false, error: 'boom' }) })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('error')
    expect(r.error?.node).toBe('main')
  })

  it('routes a decision by routeField cases', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: { kind: 'decision', agent: 'worker', task: 't', outputSchema: {}, store: 'd', routeField: 'go', cases: { 'true': ['a'], 'false': ['b'] } },
        a: { kind: 'set', assign: { x: 'A' } },
        b: { kind: 'set', assign: { x: 'B' } },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({ runAgent: async () => ({ ok: true, store: 'd', value: { go: true } }) }))
    expect(r.stopReason).toBe('completed')
    expect(r.state['x']).toBe('A')
    const r2 = await runOrchestrator(spec, agents, {}, 'main', makeHooks({ runAgent: async () => ({ ok: true, store: 'd', value: { go: false } }) }))
    expect(r2.state['x']).toBe('B')
  })

  it('errors when a decision has no matching case and no default', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'decision', agent: 'worker', task: 't', outputSchema: {}, store: 'd', routeField: 'go', cases: { 'true': ['a'] } }, a: { kind: 'set', assign: { x: 'A' } } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({ runAgent: async () => ({ ok: true, store: 'd', value: { go: false } }) }))
    expect(r.stopReason).toBe('error')
  })

  it('wires onError.retry.max into the attempt count, then aborts', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'agent', agent: 'worker', task: 't', store: 'out', onError: { kind: 'retry', max: 2 } } },
    }
    let calls = 0
    const hooks = makeHooks({ runAgent: async () => { calls++; return { ok: false, error: 'boom' } } })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('error')
    expect(calls).toBe(3) // 1 initial + 2 retries
  })

  it('pauses (not retries/errors) when the run budget fires mid-node', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'agent', agent: 'worker', task: 't', store: 'out', onError: { kind: 'retry', max: 2 } } },
    }
    let calls = 0
    const hooks = makeHooks({ runAgent: async () => { calls++; return { ok: false, error: 'interrupted' } }, isRunPaused: () => true })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('paused')
    expect(calls).toBe(1) // no retry; pause wins over onError
  })

  it('fails the run via a fail node', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'fail', message: 'attempt limit reached' } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('failed')
    expect(r.error?.message).toContain('attempt limit reached')
  })

  it('sets loopIndex inside plain loops', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'loop', maxIter: 3, body: [{ kind: 'set', assign: { li: '{loopIndex}' } }] } },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks())
    expect(r.stopReason).toBe('completed')
    expect(r.state['li']).toBe(3)
  })

  it('pauses when runTimeoutMs is exceeded', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'sequence',
          nodes: [
            { kind: 'set', assign: { a: '1' } },
            { kind: 'set', assign: { b: '2' } },
            { kind: 'set', assign: { c: '3' } },
          ],
        },
      },
    }
    let ts = 0
    const hooks = makeHooks({ now: () => ts, runTimeoutMs: () => 1000, checkpoint: () => { ts += 500 } })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('paused')
    expect(r.stack.length).toBeGreaterThan(0)
  })

  it('cancels on isCancelled', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: { main: { kind: 'set', assign: { a: '1' } } },
    }
    const hooks = makeHooks({ isCancelled: () => true })
    const r = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r.stopReason).toBe('cancelled')
  })

  it('resumes from a restored stack', async () => {
    const spec: FlowSpec = {
      name: 's', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'sequence',
          nodes: [
            { kind: 'set', assign: { a: '1' } },
            { kind: 'agent', agent: 'worker', task: 't', store: 'out' },
          ],
        },
      },
    }
    let ts = 0
    const hooks = makeHooks({
      now: () => ts,
      runTimeoutMs: () => 1000,
      checkpoint: () => { ts += 600 },
      runAgent: async () => { ts += 600; return { ok: true, store: 'out', value: 'done' } },
    })
    // Pause after the first set node.
    const r1 = await runOrchestrator(spec, agents, {}, 'main', hooks)
    expect(r1.stopReason).toBe('paused')
    // Resume with the captured stack + state.
    const r2 = await runOrchestrator(spec, agents, { a: '1' }, 'main', makeHooks({ runAgent: async () => ({ ok: true, store: 'out', value: 'done' }) }), r1)
    expect(r2.stopReason).toBe('completed')
  })

  it('gives inline nodes stable structural IDs and distinct invocation paths', async () => {
    const seen: Array<{ nodeId: string; path: string; parallel: boolean }> = []
    const spec: FlowSpec = {
      name: 'inline-ids', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'sequence',
          nodes: [
            { kind: 'flow', flow: 'a' },
            { kind: 'flow', flow: 'b' },
          ],
        },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runSubflow: async (_node, nodeId, _env, invocation) => {
        seen.push({ nodeId, path: invocation.path, parallel: invocation.parallel })
        return { ok: true, state: {} }
      },
    }))
    expect(r.stopReason).toBe('completed')
    expect(seen.map(entry => entry.nodeId)).toEqual(['main__item0', 'main__item1'])
    expect(new Set(seen.map(entry => entry.path)).size).toBe(2)
  })

  it('marks subflows in parallel branches with branch scopes', async () => {
    const seen: Array<{ nodeId: string; path: string; parallel: boolean }> = []
    const spec: FlowSpec = {
      name: 'inline-parallel', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'sequence',
          nodes: [{
            kind: 'parallel',
            branches: [
              [{ kind: 'flow', flow: 'a' }],
              [{ kind: 'flow', flow: 'b' }],
            ],
          }],
        },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runSubflow: async (_node, nodeId, _env, invocation) => {
        seen.push({ nodeId, path: invocation.path, parallel: invocation.parallel })
        return { ok: true, state: {} }
      },
    }))
    expect(r.stopReason).toBe('completed')
    expect(seen.map(entry => entry.nodeId).sort()).toEqual([
      'main__item0__branch0__item0',
      'main__item0__branch1__item0',
    ])
    expect(seen.every(entry => entry.parallel)).toBe(true)
    expect(new Set(seen.map(entry => entry.path)).size).toBe(2)
  })

  it('keeps the inline node ID stable across loop iterations but changes the invocation path', async () => {
    const seen: Array<{ nodeId: string; path: string }> = []
    const spec: FlowSpec = {
      name: 'inline-loop', state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'loop',
          maxIter: 2,
          body: [{ kind: 'flow', flow: 'a' }],
        },
      },
    }
    const r = await runOrchestrator(spec, agents, {}, 'main', makeHooks({
      runSubflow: async (_node, nodeId, _env, invocation) => {
        seen.push({ nodeId, path: invocation.path })
        return { ok: true, state: {} }
      },
    }))
    expect(r.stopReason).toBe('completed')
    expect(seen.map(entry => entry.nodeId)).toEqual(['main__body__item0', 'main__body__item0'])
    expect(new Set(seen.map(entry => entry.path)).size).toBe(2)
  })
})

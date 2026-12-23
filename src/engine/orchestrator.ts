/**
 * Pure orchestrator state machine: interprets a flow graph with an explicit,
 * serializable frame stack so runs can checkpoint and resume mid-flow.
 * Runtime I/O is injected through `OrchestratorHooks`.
 * @module @deepseek-ai/dsh-workflow-engine/orchestrator
 */

import type { AgentConfig, AgentNode, CodeNode, CommandNode, DecisionNode, EvalEnv, FlowCallNode, FlowNode, FlowSpec, Frame, OnErrorPolicy } from '../types.ts'
import { resolveNode } from './validate.ts'
import { getPath } from './path.ts'
import { renderTemplate, type ReaderRegistry } from './template.ts'
import { evalPredicate } from './predicate.ts'

export interface AgentRunOutcome {
  ok: boolean
  store?: string
  value?: unknown
  error?: string
  /** Stop the run without applying onError retry/continue/goto. */
  fatal?: boolean
}

/** Result of one `code` node execution. */
export interface CodeRunOutcome {
  ok: boolean
  patch?: Record<string, unknown>
  value?: unknown
  /** Exit the nearest loop. */
  signal?: 'break'
  /** Deliberate run failure (api.fail): stop the run, bypass onError. */
  fatal?: boolean
  error?: string
}

/** Result of one `command` node execution. */
export interface CommandRunOutcome {
  ok: boolean
  value?: unknown
  error?: string
}

/** Result of one `flow` (subflow) node execution. */
export interface SubflowRunOutcome {
  ok: boolean
  state?: Record<string, unknown>
  paused?: boolean
  cancelled?: boolean
  error?: string
}

export interface SubflowInvocation {
  /** Stable execution path (call-site positions, loop/map indices, branch scopes) for this invocation. */
  path: string
  /** True when the subflow node runs inside a parallel branch of this run. */
  parallel: boolean
}

/** Environment a code node sees (state + map/loop position). */
export type CodeEnv = EvalEnv

export interface OrchestratorHooks {
  runAgent(node: AgentNode | DecisionNode, taskText: string): Promise<AgentRunOutcome>
  /** Deterministic step. Omitted runtimes reject `code` nodes instead of skipping them. */
  runCode?(node: CodeNode, env: EvalEnv): Promise<CodeRunOutcome>
  /** Deterministic external step. Omitted runtimes reject `command` nodes. */
  runCommand?(node: CommandNode, nodeId: string, env: EvalEnv): Promise<CommandRunOutcome>
  /** Nested static flow. Omitted runtimes reject `flow` nodes. */
  runSubflow?(node: FlowCallNode, nodeId: string, env: EvalEnv, invocation: SubflowInvocation): Promise<SubflowRunOutcome>
  emit(event: string, payload: Record<string, unknown> | undefined): void
  checkpoint(snapshot: { lastNodeId: string | null; stack: Frame[]; state: Record<string, unknown> }): void | Promise<void>
  onPhase(title: string): void
  isCancelled(): boolean
  /** True when the run-level time budget fired (pause should win over onError). */
  isRunPaused?(): boolean
  now(): number
  runTimeoutMs(): number
  readers: ReaderRegistry
}

export type StepSignal =
  | { kind: 'ok' }
  | { kind: 'break' }
  | { kind: 'paused' }
  | { kind: 'cancelled' }
  | { kind: 'error'; node: string; message: string }
  | { kind: 'failed'; message: string; node?: string }

export interface OrchestratorResult {
  stopReason: 'completed' | 'paused' | 'cancelled' | 'failed' | 'error'
  lastNodeId: string | null
  stack: Frame[]
  state: Record<string, unknown>
  error?: { node: string; message: string }
}

interface RunCtx {
  spec: FlowSpec
  agents: Record<string, AgentConfig>
  state: Record<string, unknown>
  hooks: OrchestratorHooks
  stack: Frame[]
  /** Frames of enclosing runs (used for env context inside parallel branches). */
  contextFrames: Frame[]
  lastNodeId: string | null
  startTs: number
  /** True for a parallel branch: shares state but never persists a checkpoint. */
  nested?: boolean
  envExtra: Record<string, unknown>
}

function isCompound(node: FlowNode | undefined): boolean {
  if (!node) return false
  return node.kind === 'sequence' || node.kind === 'branch' || node.kind === 'loop' || node.kind === 'map'
}

/** Coerce a rendered `set` value: exact boolean/number literals become typed
 * values so predicates like `allPass==true` behave as expected. */
function coerceScalar(rendered: string): unknown {
  if (rendered === 'true') return true
  if (rendered === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(rendered)) return Number(rendered)
  return rendered
}

/** Current map/loop position derived from the active frames (never stored in
 * the checkpoint): restored runs and nested loops/maps see exactly the same
 * `item` / `loopIndex` / `as` variables as the original run. */
function frameContext(frames: readonly Frame[]): { item?: unknown; loopIndex?: number; extra: Record<string, unknown> } {
  let item: unknown
  let loopIndex: number | undefined
  const extra: Record<string, unknown> = {}
  for (const frame of frames) {
    if (frame.type === 'loop') {
      loopIndex = frame.iter
    } else if (frame.type === 'map' && frame.index > 0) {
      const value = frame.items[frame.index - 1]
      item = value
      loopIndex = frame.index - 1
      extra[frame.as] = value
    }
  }
  return { item, loopIndex, extra }
}

export async function runOrchestrator(
  spec: FlowSpec,
  agents: Record<string, AgentConfig>,
  initialState: Record<string, unknown>,
  entry: string,
  hooks: OrchestratorHooks,
  restore?: { lastNodeId: string | null; stack: Frame[] },
  envExtra: Record<string, unknown> = {},
): Promise<OrchestratorResult> {
  const root: RunCtx = {
    spec,
    agents,
    state: { ...initialState },
    hooks,
    stack: restore ? restore.stack.map(f => ({ ...f })) : [{ type: 'seq', refs: [entry], index: 0, checkpoint: false, scope: 'root' }],
    contextFrames: [],
    lastNodeId: restore?.lastNodeId ?? null,
    startTs: hooks.now(),
    envExtra,
  }

  const env = (run: RunCtx): EvalEnv => {
    const { item, loopIndex, extra } = frameContext([...run.contextFrames, ...run.stack])
    return { state: run.state, item, loopIndex, ...extra, ...run.envExtra }
  }

  const checkpoint = async (run: RunCtx): Promise<StepSignal | null> => {
    // Parallel branches never write a checkpoint: the last durable checkpoint is
    // the one before the parallel node, so a paused parallel node is re-run on
    // resume instead of resuming a half-recorded branch stack.
    if (run.nested !== true) {
      await run.hooks.checkpoint({ lastNodeId: run.lastNodeId, stack: run.stack, state: run.state })
    }
    if (run.hooks.isCancelled()) return { kind: 'cancelled' }
    if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
    const t = run.hooks.runTimeoutMs()
    if (t > 0 && run.hooks.now() - run.startTs > t) return { kind: 'paused' }
    return null
  }

  const renderPayload = (run: RunCtx, payload: Record<string, string>): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(payload)) out[k] = renderTemplate(v, env(run), run.hooks.readers)
    return out
  }

  const invocationPath = (run: RunCtx): string => {
    const frames = [...run.contextFrames, ...run.stack]
    return frames.map((frame) => {
      if (frame.type === 'seq') return `s:${frame.scope ?? ''}:${frame.index}`
      if (frame.type === 'loop') return `l:${frame.scope ?? ''}:${frame.iter}`
      return `m:${frame.scope ?? ''}:${frame.index}`
    }).join('/')
  }

  const runAgentWithRetry = async (run: RunCtx, node: AgentNode | DecisionNode): Promise<AgentRunOutcome> => {
    const taskText = renderTemplate(node.task, env(run), run.hooks.readers)
    // onError.retry.max overrides the fixed default retries (agent 1 / decision node.retry ?? 3).
    const onErrorRetry = node.onError?.kind === 'retry' ? node.onError.max : undefined
    const defRetry = onErrorRetry ?? (node.kind === 'decision' ? (node.retry ?? 3) : 1)
    let last: AgentRunOutcome = { ok: false, error: 'unknown' }
  for (let attempt = 0; attempt <= defRetry; attempt++) {
    const outcome = await run.hooks.runAgent(node, taskText)
    last = outcome
    if (outcome.ok) return outcome
    if (outcome.fatal === true) break
    if (run.hooks.isRunPaused?.()) break // run budget fired: stop retrying, pause wins
    }
    return last
  }

  /** Apply node/spec onError after an agent, decision, or code call failed. */
  const handleFailure = (
    run: RunCtx,
    node: { store?: string; optional?: boolean; onError?: OnErrorPolicy },
    nodeId: string,
    outcome: { store?: string; error?: string },
    what: string,
  ): StepSignal => {
    const p = node.onError ?? run.spec.onError
    if (p !== undefined && p.kind === 'continue') {
      run.state[outcome.store ?? p.store ?? node.store ?? nodeId] = { error: outcome.error ?? `${what} failed` }
      return { kind: 'ok' }
    }
    if (p !== undefined && p.kind === 'goto') {
      // A goto inside a parallel branch stays inside that branch.
      run.stack.length = 0
      run.stack.push({ type: 'seq', refs: [p.node], index: 0, checkpoint: false, scope: `${nodeId}__goto` })
      return { kind: 'ok' }
    }
    if (node.optional === true) {
      run.state[node.store ?? nodeId] = { error: outcome.error ?? `${what} failed` }
      return { kind: 'ok' }
    }
    return { kind: 'error', node: nodeId, message: outcome.error ?? `node ${nodeId} failed` }
  }

  const execPrimitive = async (run: RunCtx, node: FlowNode, nodeId: string): Promise<StepSignal> => {
    switch (node.kind) {
      case 'break':
        return { kind: 'break' }
      case 'fail':
        return { kind: 'failed', message: node.message, node: nodeId }
      case 'set': {
        for (const [key, tpl] of Object.entries(node.assign)) {
          run.state[key] = coerceScalar(renderTemplate(tpl, env(run), run.hooks.readers))
        }
        run.lastNodeId = nodeId
        return { kind: 'ok' }
      }
      case 'push': {
        const entry: Record<string, unknown> = {}
        for (const [field, tpl] of Object.entries(node.value)) {
          entry[field] = renderTemplate(tpl, env(run), run.hooks.readers)
        }
        const existing = run.state[node.into]
        run.state[node.into] = Array.isArray(existing) ? [...existing, entry] : [entry]
        run.lastNodeId = nodeId
        return { kind: 'ok' }
      }
      case 'emit':
        run.hooks.emit(node.event, node.payload ? renderPayload(run, node.payload) : undefined)
        run.lastNodeId = nodeId
        return { kind: 'ok' }
      case 'agent': {
        const outcome = await runAgentWithRetry(run, node)
        run.lastNodeId = nodeId
        if (outcome.ok) {
          if (outcome.store !== undefined) run.state[outcome.store] = outcome.value
          return { kind: 'ok' }
        }
        if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
        if (outcome.fatal === true) return { kind: 'failed', message: outcome.error ?? `node ${nodeId} failed`, node: nodeId }
        return handleFailure(run, node, nodeId, outcome, 'agent')
      }
      case 'decision': {
        const outcome = await runAgentWithRetry(run, node)
        run.lastNodeId = nodeId
        if (!outcome.ok) {
          if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
          if (outcome.fatal === true) return { kind: 'failed', message: outcome.error ?? `node ${nodeId} failed`, node: nodeId }
          return handleFailure(run, node, nodeId, outcome, 'agent')
        }
        if (outcome.store !== undefined) run.state[outcome.store] = outcome.value
        // Route by the selected output field's String value (decision routing).
        const value = outcome.value as Record<string, unknown> | undefined
        const route = node.routeField !== undefined ? value?.[node.routeField] : undefined
        const key = route === undefined ? undefined : String(route)
        const target = key !== undefined && node.cases[key] !== undefined ? node.cases[key] : node.default
        if (target === undefined) {
          return handleFailure(
            run, node, nodeId,
            { error: `decision: no case matches "${key ?? 'undefined'}" and no default` },
            'decision',
          )
        }
        const refs: (string | FlowNode)[] = Array.isArray(target) ? target : [target]
        run.stack.push({ type: 'seq', refs, index: 0, checkpoint: false, scope: `${nodeId}__decision` })
        return { kind: 'ok' }
      }
      case 'code': {
        if (run.hooks.runCode === undefined) {
          return { kind: 'error', node: nodeId, message: 'code nodes are not supported by this runtime' }
        }
        // Retries stay engine-owned: a pure code node is cheap to re-run.
        const retryMax = node.onError?.kind === 'retry' ? (node.onError.max ?? 0) : 0
        let outcome: CodeRunOutcome = { ok: false, error: 'unknown' }
        for (let attempt = 0; attempt <= retryMax; attempt++) {
          outcome = await run.hooks.runCode(node, env(run))
          if (outcome.ok) break
          if (run.hooks.isRunPaused?.()) break
        }
        run.lastNodeId = nodeId
        if (!outcome.ok) {
          if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
        if (outcome.fatal === true) return { kind: 'failed', message: outcome.error ?? `node ${nodeId} failed`, node: nodeId }
          return handleFailure(run, node, nodeId, outcome, 'code')
        }
        if (outcome.patch !== undefined) {
          for (const [key, value] of Object.entries(outcome.patch)) run.state[key] = value
        }
        if (outcome.value !== undefined) {
          if (node.store === undefined) {
            return { kind: 'error', node: nodeId, message: 'code node returned a value but declares no store' }
          }
          run.state[node.store] = outcome.value
        }
        if (outcome.signal === 'break') return { kind: 'break' }
        return { kind: 'ok' }
      }
      case 'command': {
        if (run.hooks.runCommand === undefined) {
          return { kind: 'error', node: nodeId, message: 'command nodes are not supported by this runtime' }
        }
        const retryMax = node.onError?.kind === 'retry' ? (node.onError.max ?? 0) : 0
        let outcome: CommandRunOutcome = { ok: false, error: 'unknown' }
        for (let attempt = 0; attempt <= retryMax; attempt++) {
          outcome = await run.hooks.runCommand(node, nodeId, env(run))
          if (outcome.ok) break
          if (run.hooks.isRunPaused?.()) break
        }
        run.lastNodeId = nodeId
        if (!outcome.ok) {
          if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
          return handleFailure(run, node, nodeId, outcome, 'command')
        }
        if (node.store !== undefined && 'value' in outcome) run.state[node.store] = outcome.value
        return { kind: 'ok' }
      }
      case 'flow': {
        if (run.hooks.runSubflow === undefined) {
          return { kind: 'error', node: nodeId, message: 'flow nodes are not supported by this runtime' }
        }
        const retryMax = node.onError?.kind === 'retry' ? (node.onError.max ?? 0) : 0
        let outcome: SubflowRunOutcome = { ok: false, error: 'unknown' }
        for (let attempt = 0; attempt <= retryMax; attempt++) {
          outcome = await run.hooks.runSubflow(node, nodeId, env(run), {
            path: invocationPath(run),
            parallel: run.nested === true,
          })
          if (outcome.ok || outcome.paused === true || outcome.cancelled === true) break
          if (run.hooks.isRunPaused?.()) break
        }
        run.lastNodeId = nodeId
        if (outcome.cancelled === true) return { kind: 'cancelled' }
        if (outcome.paused === true) return { kind: 'paused' }
        if (!outcome.ok) {
          if (run.hooks.isRunPaused?.()) return { kind: 'paused' }
          return handleFailure(run, node, nodeId, outcome, 'subflow')
        }
        if (node.inheritState === true && outcome.state !== undefined) Object.assign(run.state, outcome.state)
        if (node.store !== undefined) run.state[node.store] = outcome.state
        return { kind: 'ok' }
      }
      case 'parallel': {
        const signals = await Promise.all(
          node.branches.map((b, index) => execBranchList(run, b, `${nodeId}__branch${index}`)),
        )
        if (run.hooks.isCancelled() || signals.some(s => s.kind === 'cancelled')) return { kind: 'cancelled' }
        if (run.hooks.isRunPaused?.() || signals.some(s => s.kind === 'paused')) return { kind: 'paused' }
        const err = signals.find(s => s.kind === 'error')
        if (err) return err
        const failed = signals.find(s => s.kind === 'failed')
        if (failed) return failed
        if (signals.some(s => s.kind === 'break')) return { kind: 'break' }
        run.lastNodeId = nodeId
        return { kind: 'ok' }
      }
      default:
        return { kind: 'error', node: nodeId, message: `unsupported node kind "${(node as { kind: string }).kind}"` }
    }
  }

  // A parallel branch gets its own execution stack but shares state, and it
  // inherits the enclosing frames as context (map/loop variables).
  const execBranchList = async (parent: RunCtx, refs: (string | FlowNode)[], scope: string): Promise<StepSignal> => {
    const branch: RunCtx = {
      ...parent,
      stack: [{ type: 'seq', refs, index: 0, checkpoint: false, scope }],
      contextFrames: [...parent.contextFrames, ...parent.stack],
      nested: true,
    }
    return await drive(branch)
  }

  const drive = async (run: RunCtx): Promise<StepSignal> => {
    for (;;) {
      if (run.stack.length === 0) return { kind: 'ok' }
      const top = run.stack[run.stack.length - 1]!
      if (top.type === 'seq') {
        if (top.index >= top.refs.length) {
          const wasCheckpoint = top.checkpoint
          run.stack.pop()
          if (wasCheckpoint) {
            const p = await checkpoint(run)
            if (p) return p
          }
          continue
        }
        const ref = top.refs[top.index]!
        const slot = top.index
        top.index++
        const node = resolveNode(run.spec, ref)
        if (!node) return { kind: 'error', node: String(ref), message: 'unknown node' }
        const nodeId = typeof ref === 'string'
          ? ref
          : top.scope === undefined ? 'inline' : `${top.scope}__item${slot}`
        if (node.when !== undefined && !evalPredicate(node.when, env(run), run.hooks.readers)) continue
        if (isCompound(node)) {
          if (node.kind === 'sequence') run.stack.push({ type: 'seq', refs: node.nodes, index: 0, checkpoint: false, scope: nodeId })
          else if (node.kind === 'branch') {
            const takeThen = evalPredicate(node.if, env(run), run.hooks.readers)
            const raw = takeThen ? node.then : (node.else ?? [])
            const chosen: (string | FlowNode)[] = Array.isArray(raw) ? raw : [raw]
            run.stack.push({ type: 'seq', refs: chosen, index: 0, checkpoint: false, scope: `${nodeId}__${takeThen ? 'then' : 'else'}` })
          } else if (node.kind === 'loop') {
      run.stack.push({
        type: 'loop', body: node.body, iter: 0, maxIter: node.maxIter, until: node.until,
        onExhausted: node.onExhausted, scope: `${nodeId}__body`,
      })
          } else if (node.kind === 'map') {
            const items = getPath(run.state, node.items)
            if (!Array.isArray(items)) return { kind: 'error', node: node.items, message: 'map items is not an array' }
            run.stack.push({ type: 'map', items, index: 0, as: node.as, forEach: node.forEach, scope: `${nodeId}__forEach` })
          }
          continue
        }
        const sig = await execPrimitive(run, node, nodeId)
        if (run.hooks.isCancelled()) return { kind: 'cancelled' }
        if (sig.kind === 'break') {
          // Pop up to and including the nearest loop frame; stop the flow if none.
          let found = false
          while (run.stack.length > 0) {
            const f = run.stack.pop()!
            if (f.type === 'loop') { found = true; break }
          }
          if (!found) return { kind: 'break' }
          continue
        }
        if (sig.kind !== 'ok') return sig
        const p = await checkpoint(run)
        if (p) return p
        continue
      }
      if (top.type === 'loop') {
        if (top.until !== undefined && evalPredicate(top.until, env(run), run.hooks.readers)) { run.stack.pop(); continue }
        if (top.iter >= top.maxIter) {
          if (top.onExhausted === 'fail') {
            const loopNode = top.scope?.replace(/__body$/, '') ?? 'loop'
            return { kind: 'failed', message: `loop ${loopNode} exhausted after ${top.maxIter} iterations`, node: loopNode }
          }
          run.stack.pop()
          continue
        }
        top.iter++
        run.hooks.onPhase(`loop#${top.iter}`)
        run.stack.push({ type: 'seq', refs: top.body, index: 0, checkpoint: true, scope: top.scope })
        continue
      }
      if (top.type === 'map') {
        if (top.index >= top.items.length) { run.stack.pop(); continue }
        top.index++
        run.hooks.onPhase(`map#${top.index}`)
        run.stack.push({ type: 'seq', refs: top.forEach, index: 0, checkpoint: true, scope: top.scope })
        continue
      }
      return { kind: 'error', node: run.lastNodeId ?? '?', message: 'corrupt stack' }
    }
  }

  const signal = await drive(root)
  switch (signal.kind) {
    case 'ok':
    case 'break':
      return { stopReason: 'completed', lastNodeId: root.lastNodeId, stack: root.stack, state: root.state }
    case 'paused':
      return { stopReason: 'paused', lastNodeId: root.lastNodeId, stack: root.stack, state: root.state }
    case 'cancelled':
      return { stopReason: 'cancelled', lastNodeId: root.lastNodeId, stack: root.stack, state: root.state }
    case 'failed':
    return { stopReason: 'failed', lastNodeId: root.lastNodeId, stack: root.stack, state: root.state, error: { node: signal.node ?? 'fail', message: signal.message } }
    case 'error':
      return { stopReason: 'error', lastNodeId: root.lastNodeId, stack: root.stack, state: root.state, error: signal }
  }
}

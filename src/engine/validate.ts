/**
 * Pure validator for a loaded flow spec + agents + tool input.
 * Fails loud before any agent starts (G2/G4/G7).
 * @module @deepseek-ai/dsh-workflow-engine/validate
 */

import { isAbsolute } from 'node:path'
import type { AgentConfig, CapabilityManifest, FlowNode, FlowSpec, StateFieldSpec } from '../types.ts'
import { checkTemplate } from './template.ts'
import { checkPredicate } from './predicate.ts'
import { buildCapabilityManifest, type CapabilitySource } from './capabilities.ts'
import type { ReaderRegistry } from './template.ts'

export interface ValidationResult {
  ok: boolean
  errors: string[]
}

/** Safe filesystem id: letters/digits/underscore/hyphen (used for flowId,
 * agentId, runId — all become path segments). */
export function assertSafeId(name: string, value: unknown): string | null {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    return `${name} must be a non-empty string of [a-zA-Z0-9_-]`
  }
  return null
}

const STATE_TYPES = ['string', 'number', 'boolean', 'json', 'array']

export function asRefList(ref: string | string[]): (string | FlowNode)[] {
  return Array.isArray(ref) ? ref : [ref]
}

export function childRefs(n: FlowNode): (string | FlowNode)[] {
  switch (n.kind) {
    case 'sequence': return n.nodes
    case 'branch': return [...asRefList(n.then), ...(n.else === undefined ? [] : asRefList(n.else))]
    case 'parallel': return n.branches.flat()
    case 'map': return n.forEach
    case 'loop': return n.body
    case 'decision': return [
      ...Object.values(n.cases).flatMap(ref => asRefList(ref)),
      ...(n.default === undefined ? [] : asRefList(n.default)),
    ]
    default: return []
  }
}

export function resolveNode(spec: FlowSpec, ref: string | FlowNode): FlowNode | undefined {
  if (typeof ref === 'string') return spec.nodes[ref]
  return ref
}

/** Collect every agent id referenced by a node sub-tree (recursively). */
export function collectAgentIds(spec: FlowSpec, refs: (string | FlowNode)[]): string[] {
  const out: string[] = []
  const visited = new Set<string | FlowNode>()
  const visit = (ref: string | FlowNode): void => {
    if (visited.has(ref)) return
    visited.add(ref)
    const node = resolveNode(spec, ref)
    if (!node) return
    if (node.kind === 'agent' || node.kind === 'decision') out.push(node.agent)
    for (const r of childRefs(node)) visit(r)
  }
  for (const r of refs) visit(r)
  return out
}

/** Collect every named node reachable from `entry` (guards against dead
 * nodes that are declared but never wired into the flow). */
function collectReachableNamedNodes(spec: FlowSpec): Set<string> {
  const visited = new Set<string>()
  const walkRefs = (refs: (string | FlowNode)[]): void => {
    for (const r of refs) walk(r)
  }
  const walkDecision = (node: Extract<FlowNode, { kind: 'decision' }>): void => {
    for (const caseRef of Object.values(node.cases)) walkRefs(asRefList(caseRef))
    if (node.default !== undefined) walkRefs(asRefList(node.default))
  }
  const walk = (ref: string | FlowNode): void => {
    if (typeof ref === 'string') {
      if (visited.has(ref)) return
      const node = spec.nodes[ref]
      if (!node) return
      visited.add(ref)
      walkRefs(childRefs(node))
      if (node.kind === 'decision') walkDecision(node)
      return
    }
    walkRefs(childRefs(ref))
    if (ref.kind === 'decision') walkDecision(ref)
  }
  walk(spec.entry)
  return visited
}

/** A `break` must appear inside a loop body; otherwise it silently ends the
 * whole run as completed, which is a spec bug. */
function validateBreakPlacement(spec: FlowSpec, errors: string[]): void {
  const walk = (refs: (string | FlowNode)[], insideLoop: boolean, visited: Set<string>): void => {
    for (const ref of refs) {
      if (typeof ref === 'string') {
        if (visited.has(ref)) continue
        const node = spec.nodes[ref]
        if (!node) continue
        visited.add(ref)
        if (node.kind === 'break' && !insideLoop) errors.push(`node ${ref}: break must be inside a loop`)
        if (node.kind === 'loop') walk(node.body, true, visited)
        else walk(childRefs(node), insideLoop, visited)
      } else {
        if (ref.kind === 'break' && !insideLoop) errors.push('inline break must be inside a loop')
        if (ref.kind === 'loop') walk(ref.body, true, visited)
        else walk(childRefs(ref), insideLoop, visited)
      }
    }
  }
  walk([spec.entry], false, new Set())
}

function validateStateField(key: string, f: StateFieldSpec, errors: string[]): void {
  if (!STATE_TYPES.includes(f.type)) {
    errors.push(`state.${key}: unknown type "${f.type}"`)
    return
  }
  if (f.path !== undefined && typeof f.path !== 'boolean') {
    errors.push(`state.${key}: path must be a boolean`)
  }
  if (f.path === true && f.type !== 'string') {
    errors.push(`state.${key}: path is only supported on string fields`)
  }
  if (f.type === 'array') {
    if (f.element === undefined || typeof f.element !== 'object') {
      errors.push(`state.${key}: array requires an element spec`)
    } else validateStateField(key, f.element, errors)
  }
}

function validateValueAgainstField(value: unknown, field: StateFieldSpec, path: string, errors: string[]): void {
  switch (field.type) {
    case 'string': if (typeof value !== 'string') errors.push(`${path}: expected string`); break
    case 'number': if (typeof value !== 'number' || Number.isNaN(value)) errors.push(`${path}: expected number`); break
    case 'boolean': if (typeof value !== 'boolean') errors.push(`${path}: expected boolean`); break
    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`${path}: expected array`)
      } else if (field.element !== undefined) {
        for (let i = 0; i < value.length; i++) {
          validateValueAgainstField(value[i], field.element, `${path}[${i}]`, errors)
        }
      }
      break
    case 'json': break
  }
}

function validateInputAgainstShape(input: unknown, shape: Record<string, StateFieldSpec>, errors: string[]): void {
  if (input === undefined || input === null) {
    const missing = Object.entries(shape).filter(([, f]) => f.required).map(([k]) => k)
    if (missing.length > 0) errors.push(`input: missing required state field(s): ${missing.join(', ')}`)
    return
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    errors.push('input: expected an object matching the state shape')
    return
  }
  const obj = input as Record<string, unknown>
  for (const [key, f] of Object.entries(shape)) {
    const v = obj[key]
    if (v === undefined) {
      if (f.required) errors.push(`input: missing required state field "${key}"`)
      continue
    }
    validateValueAgainstField(v, f, `input.${key}`, errors)
  }
}

/** Validate a final state object against a `returns` state shape. */
export function validateStateAgainstShape(
  state: unknown,
  shape: Record<string, StateFieldSpec>,
): ValidationResult {
  const errors: string[] = []
  validateInputAgainstShape(state, shape, errors)
  return { ok: errors.length === 0, errors: errors.map(message => message.replace(/^input/, 'state')) }
}

/** Validate a full flow + agents (+ optional input). */
export function validateFlowSpec(
  spec: FlowSpec,
  agents: Record<string, AgentConfig>,
  input: unknown,
  readers: ReaderRegistry,
  validateInput = true,
): ValidationResult {
  const errors: string[] = []
  if (spec === null || typeof spec !== 'object') return { ok: false, errors: ['spec: expected an object'] }
  if (typeof spec.name !== 'string' || spec.name === '') errors.push('spec: missing name')
  else {
    const idErr = assertSafeId('spec.name', spec.name)
    if (idErr !== null) errors.push(`spec: ${idErr}`)
  }
  if (typeof spec.entry !== 'string' || spec.entry === '') errors.push('spec: missing entry')
  if (spec.dependencies !== undefined
    && (!Array.isArray(spec.dependencies) || !spec.dependencies.every(dep => typeof dep === 'string' && dep !== ''))) {
    errors.push('spec.dependencies must be an array of non-empty paths')
  }
  if (spec.sharedWorkspace !== undefined) {
    if (typeof spec.sharedWorkspace !== 'string' || spec.sharedWorkspace.trim() === '') {
      errors.push('spec.sharedWorkspace must be a non-empty template')
    } else {
      const err = checkTemplate(spec.sharedWorkspace, readers)
      if (err !== null) errors.push(`spec.sharedWorkspace: ${err}`)
    }
  }
  if (spec.returns !== undefined) {
    if (spec.returns === null || typeof spec.returns !== 'object' || Array.isArray(spec.returns)) {
      errors.push('spec.returns must be a state shape object')
    } else {
      for (const [k, f] of Object.entries(spec.returns)) validateStateField(k, f, errors)
    }
  }
  if (spec.capabilities !== undefined) {
    const c = spec.capabilities
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      errors.push('spec.capabilities must be an object')
    } else {
      const known = new Set(['approval', 'code', 'commands', 'models'])
      for (const key of Object.keys(c)) {
        if (!known.has(key)) errors.push(`spec.capabilities: unknown field "${key}"`)
      }
      if (c.approval !== undefined && c.approval !== 'auto' && c.approval !== 'task' && c.approval !== 'none') {
        errors.push("spec.capabilities.approval must be 'auto', 'task', or 'none'")
      }
      if (c.code !== undefined && typeof c.code !== 'boolean') {
        errors.push('spec.capabilities.code must be a boolean')
      }
      if (c.commands !== undefined && c.commands !== 'none' && c.commands !== 'sandboxed' && c.commands !== 'host') {
        errors.push("spec.capabilities.commands must be 'none', 'sandboxed', or 'host'")
      }
      if (c.models !== undefined
        && (!Array.isArray(c.models) || !c.models.every(model => typeof model === 'string' && model !== ''))) {
        errors.push('spec.capabilities.models must be an array of non-empty provider/model strings')
      }
    }
  }

  // state shape
  if (spec.state === null || typeof spec.state !== 'object') {
    errors.push('spec: state must be an object')
  } else {
    for (const [k, f] of Object.entries(spec.state)) validateStateField(k, f, errors)
    if (validateInput) validateInputAgainstShape(input, spec.state, errors)
  }

  if (spec.nodes === null || typeof spec.nodes !== 'object') {
    errors.push('spec: nodes must be an object')
    return { ok: false, errors }
  }

  if (spec.defaults?.visibility !== undefined && spec.defaults.visibility !== 'listed' && spec.defaults.visibility !== 'hidden') {
    errors.push("spec.defaults.visibility must be 'listed' or 'hidden'")
  }
  if (spec.defaults?.transcript !== undefined && spec.defaults.transcript !== 'none' && spec.defaults.transcript !== 'run') {
    errors.push("spec.defaults.transcript must be 'none' or 'run'")
  }
  if (spec.defaults?.maxTokens !== undefined
    && (typeof spec.defaults.maxTokens !== 'number' || !Number.isFinite(spec.defaults.maxTokens) || spec.defaults.maxTokens <= 0)) {
    errors.push('spec.defaults.maxTokens must be a positive number')
  }

  // entry exists
  if (typeof spec.entry === 'string' && spec.nodes[spec.entry] === undefined) {
    errors.push(`spec: entry node "${spec.entry}" not found`)
  }

  const knownIds = new Set(Object.keys(spec.nodes))
  const agentIds = new Set(Object.keys(agents))
  const sessionAgents = new Set(Object.keys(agents).filter(id => agents[id]?.memory === 'session'))

  // onError grammar + goto target
  if (spec.onError !== undefined) validateOnError(spec.onError, errors)

  const validateNode = (id: string, node: FlowNode): void => {
    if (node.when !== undefined) {
      if (typeof node.when !== 'string') errors.push(`node ${id}: when must be a string predicate`)
      else checkPred(node.when, readers, `node ${id}.when`)
    }
    if (node.optional !== undefined && typeof node.optional !== 'boolean') {
      errors.push(`node ${id}: optional must be a boolean`)
    }
    if (node.optional === true && !['agent', 'decision', 'code', 'command', 'flow'].includes(node.kind)) {
      errors.push(`node ${id}: optional is only supported on agent/decision/code/command/flow nodes`)
    }
    switch (node.kind) {
      case 'agent':
        if (!agentIds.has(node.agent)) errors.push(`node ${id}: unknown agent "${node.agent}"`)
        checkTpl(node.task, readers, `node ${id}.task`)
        if (node.onError !== undefined) validateOnError(node.onError, errors)
        break
      case 'decision':
        if (!agentIds.has(node.agent)) errors.push(`node ${id}: unknown agent "${node.agent}"`)
        checkTpl(node.task, readers, `node ${id}.task`)
        if (node.onError !== undefined) validateOnError(node.onError, errors)
        for (const caseRef of Object.values(node.cases)) for (const r of asRefList(caseRef)) checkRefs(id, r)
        if (node.default !== undefined) for (const r of asRefList(node.default)) checkRefs(id, r)
        break
      case 'branch':
        checkPred(node.if, readers, `node ${id}.if`)
        for (const r of asRefList(node.then)) checkRefs(id, r)
        if (node.else !== undefined) for (const r of asRefList(node.else)) checkRefs(id, r)
        break
      case 'sequence':
        for (const r of node.nodes) checkRefs(id, r)
        break
      case 'parallel':
        for (const branch of node.branches) for (const r of branch) checkRefs(id, r)
        break
      case 'map':
        for (const r of node.forEach) checkRefs(id, r)
        break
      case 'loop':
        if (!Number.isInteger(node.maxIter) || node.maxIter < 1) {
          errors.push(`node ${id}: loop requires a positive integer maxIter`)
        }
        if (node.onExhausted !== undefined && node.onExhausted !== 'continue' && node.onExhausted !== 'fail') {
          errors.push(`node ${id}: onExhausted must be 'continue' or 'fail'`)
        }
        if (node.until !== undefined) checkPred(node.until, readers, `node ${id}.until`)
        for (const r of node.body) checkRefs(id, r)
        break
      case 'set':
        for (const v of Object.values(node.assign)) checkTpl(v, readers, `node ${id}.assign`)
        break
      case 'push':
        for (const v of Object.values(node.value)) checkTpl(v, readers, `node ${id}.value`)
        break
      case 'emit': break
      case 'break': break
      case 'fail':
        if (typeof node.message !== 'string' || node.message === '') errors.push(`node ${id}: fail requires a message`)
        break
      case 'code': {
        if (typeof node.run === 'string') {
          if (node.run.trim() === '') errors.push(`node ${id}: code.run must be a non-empty body or { module }`)
        } else if (node.run === null || typeof node.run !== 'object' || typeof node.run.module !== 'string' || node.run.module === '') {
          errors.push(`node ${id}: code.run must be a non-empty body or { module: "./file.mjs" }`)
        }
        if (node.store !== undefined && (typeof node.store !== 'string' || node.store === '')) {
          errors.push(`node ${id}: code.store must be a non-empty state key`)
        }
        if (node.timeoutMs !== undefined && (typeof node.timeoutMs !== 'number' || !(node.timeoutMs > 0))) {
          errors.push(`node ${id}: code.timeoutMs must be a positive number`)
        }
        if (node.onError !== undefined) validateOnError(node.onError, errors)
        break
      }
      case 'command': {
        if (typeof node.run !== 'string' || node.run.trim() === '') {
          errors.push(`node ${id}: command.run must be a non-empty executable`)
        }
        if (node.args !== undefined && (!Array.isArray(node.args) || !node.args.every(arg => typeof arg === 'string'))) {
          errors.push(`node ${id}: command.args must be an array of strings`)
        }
        if (node.cwd !== undefined && (typeof node.cwd !== 'string' || node.cwd === '')) {
          errors.push(`node ${id}: command.cwd must be a non-empty string`)
        }
        if (node.env !== undefined) {
          if (node.env === null || typeof node.env !== 'object' || Array.isArray(node.env)
            || !Object.values(node.env).every(value => typeof value === 'string')) {
            errors.push(`node ${id}: command.env must be an object of strings`)
          }
        }
        if (node.parse !== undefined && node.parse !== 'json' && node.parse !== 'text') {
          errors.push(`node ${id}: command.parse must be 'json' or 'text'`)
        }
        if (node.store !== undefined && (typeof node.store !== 'string' || node.store === '')) {
          errors.push(`node ${id}: command.store must be a non-empty state key`)
        }
        if (node.timeoutMs !== undefined && (typeof node.timeoutMs !== 'number' || !(node.timeoutMs > 0))) {
          errors.push(`node ${id}: command.timeoutMs must be a positive number`)
        }
        if (node.idempotencyKey !== undefined && (typeof node.idempotencyKey !== 'string' || node.idempotencyKey === '')) {
          errors.push(`node ${id}: command.idempotencyKey must be a non-empty string`)
        }
        if (node.dependencies !== undefined
          && (!Array.isArray(node.dependencies) || !node.dependencies.every(dep => typeof dep === 'string' && dep !== ''))) {
          errors.push(`node ${id}: command.dependencies must be an array of non-empty paths`)
        }
        if (node.sandbox !== undefined && node.sandbox !== 'read-only' && node.sandbox !== 'workspace-write') {
          errors.push(`node ${id}: sandbox must be 'read-only' or 'workspace-write'`)
        }
        if (node.onError !== undefined) validateOnError(node.onError, errors)
        break
      }
      case 'flow': {
        if (typeof node.flow !== 'string' || node.flow.trim() === '') {
          errors.push(`node ${id}: flow requires a non-empty flow reference`)
        }
        if (node.input !== undefined && (node.input === null || typeof node.input !== 'object' || Array.isArray(node.input))) {
          errors.push(`node ${id}: flow.input must be an object`)
        }
        if (node.inheritState !== undefined && typeof node.inheritState !== 'boolean') {
          errors.push(`node ${id}: flow.inheritState must be a boolean`)
        }
        if (node.store !== undefined && (typeof node.store !== 'string' || node.store === '')) {
          errors.push(`node ${id}: flow.store must be a non-empty state key`)
        }
        if (node.onError !== undefined) validateOnError(node.onError, errors)
        break
      }
      default:
        errors.push(`node ${id}: unknown node kind`)
    }
    for (const ref of childRefs(node)) {
      if (typeof ref !== 'string') validateNode(`${id} (inline)`, ref)
    }
  }

  const checkRefs = (from: string, ref: string | FlowNode): void => {
    if (typeof ref === 'string' && !knownIds.has(ref)) {
      errors.push(`node ${from}: references unknown node "${ref}"`)
    }
  }

  const checkTpl = (tpl: string, r: ReaderRegistry, where: string): void => {
    const err = checkTemplate(tpl, r)
    if (err !== null) errors.push(`${where}: ${err}`)
  }

  const checkPred = (expr: string, r: ReaderRegistry, where: string): void => {
    const err = checkPredicate(expr, r)
    if (err !== null) errors.push(`${where}: ${err}`)
  }

  function validateOnError(p: NonNullable<FlowSpec['onError']>, errs: string[]): void {
    if (p.kind === 'retry' && p.max !== undefined && (!Number.isInteger(p.max) || p.max < 0)) {
      errs.push('onError.retry: max must be a non-negative integer')
    }
    if (p.kind === 'goto' && !knownIds.has(p.node)) {
      errs.push(`onError.goto: unknown node "${p.node}"`)
    }
  }

  for (const [id, node] of Object.entries(spec.nodes)) validateNode(id, node)

  // Dead-node guard: every declared node must be reachable from the entry.
  if (spec.nodes[spec.entry] !== undefined) {
    const reachable = collectReachableNamedNodes(spec)
    for (const id of Object.keys(spec.nodes)) {
      if (!reachable.has(id)) errors.push(`node ${id}: not reachable from entry`)
    }
    validateBreakPlacement(spec, errors)
  }

  // Parallel state conflicts: branches share one state object. Reject declared
  // writes to the same key across branches (code patches are dynamic and not
  // statically visible).
  const declaredWrites = (refs: (string | FlowNode)[]): Set<string> => {
    const keys = new Set<string>()
    const visited = new Set<string | FlowNode>()
    const visit = (ref: string | FlowNode): void => {
      if (visited.has(ref)) return
      visited.add(ref)
      const node = resolveNode(spec, ref)
      if (!node) return
      if (node.kind === 'agent' || node.kind === 'decision' || node.kind === 'code') {
        if (node.store !== undefined) keys.add(node.store)
      } else if (node.kind === 'set') {
        for (const k of Object.keys(node.assign)) keys.add(k)
      } else if (node.kind === 'push') {
        keys.add(node.into)
      }
      for (const r of childRefs(node)) visit(r)
    }
    for (const r of refs) visit(r)
    return keys
  }

  // Parallel same-session-agent conflict (G2): a parallel must not reuse a
  // `memory: session` agent across more than one branch.
  for (const [id, node] of Object.entries(spec.nodes)) {
    if (node.kind !== 'parallel') continue
    const seen = new Set<string>()
    const writers = new Map<string, number>()
    for (const [branchIndex, branch] of node.branches.entries()) {
      const ids = new Set(collectAgentIds(spec, branch).filter(a => sessionAgents.has(a)))
      for (const a of ids) {
        if (seen.has(a)) errors.push(`node ${id}: parallel reuses session-mode agent "${a}" across branches`)
        seen.add(a)
      }
      for (const key of declaredWrites(branch)) {
        const previous = writers.get(key)
        if (previous !== undefined) {
          errors.push(`node ${id}: parallel branches ${previous} and ${branchIndex} both write state "${key}"`)
        } else {
          writers.set(key, branchIndex)
        }
      }
    }
  }

  if (spec.capabilities !== undefined
    && spec.capabilities !== null
    && typeof spec.capabilities === 'object'
    && !Array.isArray(spec.capabilities)) {
    const manifest = buildCapabilityManifest(spec, agents)
    checkCapabilityConstraints(spec.capabilities, manifest, errors)
  }

  return { ok: errors.length === 0, errors }
}

/** Check declared constraints against a manifest (own flow or aggregated tree). */
function checkCapabilityConstraints(
  c: NonNullable<FlowSpec['capabilities']>,
  manifest: CapabilityManifest,
  errors: string[],
): void {
  if (c.code === false && manifest.codeNodes > 0) {
    errors.push('spec.capabilities.code=false but the flow contains code nodes')
  }
  if (c.commands === 'none'
    && (manifest.commands.host.length > 0 || manifest.commands.sandboxed.length > 0)) {
    errors.push('spec.capabilities.commands=none but the flow contains command nodes')
  }
  if (c.commands === 'sandboxed' && manifest.commands.host.length > 0) {
    errors.push('spec.capabilities.commands=sandboxed but the flow contains host command node(s)')
  }
  if (Array.isArray(c.models)) {
    const allowed = new Set(c.models)
    for (const agent of manifest.agents) {
      if (!allowed.has(agent.model)) {
        errors.push(`spec.capabilities.models does not include agent ${agent.flow}/${agent.id} model "${agent.model}"`)
      }
    }
  }
}

/** Validate a top-level declaration against statically reachable subflows too. */
export function validateCapabilityAggregate(
  spec: FlowSpec,
  agents: Record<string, AgentConfig>,
  subflows: readonly CapabilitySource[],
  errors: string[],
): void {
  if (spec.capabilities === undefined) return
  const manifest = buildCapabilityManifest(spec, agents, subflows)
  checkCapabilityConstraints(spec.capabilities, manifest, errors)
}

/** Validate the agents config itself. */
export function validateAgents(agents: Record<string, AgentConfig>): ValidationResult {
  const errors: string[] = []
  for (const [id, a] of Object.entries(agents)) {
    if (a === null || typeof a !== 'object') { errors.push(`agent ${id}: expected an object`); continue }
    const idErr = assertSafeId(`agent id`, id)
    if (idErr !== null) errors.push(`agent ${id}: ${idErr}`)
    if (typeof a.persona !== 'string' && typeof a.personaRef !== 'string') {
      errors.push(`agent ${id}: persona or personaRef is required`)
    }
    if (typeof a.persona === 'string' && typeof a.personaRef === 'string') {
      errors.push(`agent ${id}: persona and personaRef are mutually exclusive`)
    }
    if (typeof a.personaRef === 'string' && !/^[A-Za-z0-9_-]+$/.test(a.personaRef)) {
      errors.push(`agent ${id}: personaRef must match [A-Za-z0-9_-]+`)
    }
    if (a.visibility !== undefined && a.visibility !== 'listed' && a.visibility !== 'hidden') {
      errors.push(`agent ${id}: visibility must be 'listed' or 'hidden'`)
    }
    if (a.transcript !== undefined && a.transcript !== 'none' && a.transcript !== 'run') {
      errors.push(`agent ${id}: transcript must be 'none' or 'run'`)
    }
    if (a.tools !== undefined) {
      if (!Array.isArray(a.tools) || !a.tools.every(t => typeof t === 'string')) {
        errors.push(`agent ${id}: tools must be an array of absolute file paths`)
      } else if (!a.tools.every(t => isAbsolute(t))) {
        errors.push(`agent ${id}: tools entries must be absolute paths`)
      }
    }
    if (a.skills !== undefined) {
      if (!Array.isArray(a.skills) || !a.skills.every(s => typeof s === 'string')) {
        errors.push(`agent ${id}: skills must be an array of absolute folder paths`)
      } else if (!a.skills.every(s => isAbsolute(s))) {
        errors.push(`agent ${id}: skills entries must be absolute paths`)
      }
    }
    for (const field of ['allowTools', 'denyTools', 'workspaceWriteRoots'] as const) {
      const value = a[field]
      if (value !== undefined && (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item !== ''))) {
        errors.push(`agent ${id}: ${field} must be an array of non-empty strings`)
      }
    }
    if (!a.model || typeof a.model !== 'object' || typeof a.model.provider !== 'string' || typeof a.model.model !== 'string') {
      errors.push(`agent ${id}: model.provider/model required`)
    }
    if (a.sandbox !== undefined && !['read-only', 'workspace-write', 'danger-full-access'].includes(a.sandbox)) {
      errors.push(`agent ${id}: sandbox must be 'read-only', 'workspace-write', or 'danger-full-access'`)
    }
    if (a.memory !== 'session' && a.memory !== 'none') errors.push(`agent ${id}: memory must be 'session' or 'none'`)
  }
  return { ok: errors.length === 0, errors }
}

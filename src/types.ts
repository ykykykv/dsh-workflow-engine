/**
 * Shared types for the dsh-workflow-engine plugin: the flow spec vocabulary,
 * agent config, checkpoint, and tool-contract shapes.
 * @module @deepseek-ai/dsh-workflow-engine
 */

/** State-shape field descriptor for the top-of-spec state declaration. */
export interface StateFieldSpec {
  type: 'string' | 'number' | 'boolean' | 'json' | 'array'
  element?: StateFieldSpec
  /** Must be provided via run_workflow `input` (flow cannot start without it). */
  required?: boolean
  /** Treat this string input as a filesystem path: a relative value is resolved
   * against the session workspace when the flow loads, so member agents (whose
   * cwd is their own run-isolated workspace) receive an absolute path. */
  path?: boolean
}

/** Declared run-state shape: validation + checkpoint serialization. */
export type StateShape = Record<string, StateFieldSpec>

/** Failure policy at spec or node level. */
export type OnErrorPolicy =
  | { kind: 'abort' }
  | { kind: 'retry'; max?: number }
  | { kind: 'continue'; store?: string }
  | { kind: 'goto'; node: string }

/** A JSON-Schema node used for decision output. */
export type JsonSchema = Record<string, unknown>

/** Common node guards: `when` skips a node; `optional` tolerates a leaf failure. */
export interface NodeGuards {
  /** Predicate evaluated before the node; false skips it (flat nodes only for isCompound). */
  when?: string
  /** Leaf nodes only: a failure is recorded like onError continue instead of aborting. */
  optional?: boolean
}

/** Agent node: call one agent with a templated task. */
export interface AgentNode extends NodeGuards {
  kind: 'agent'
  agent: string
  task: string
  outputSchema?: JsonSchema
  store?: string
  timeoutMs?: number
  onError?: OnErrorPolicy
}

/** Decision node: a routing agent whose schema-validated output selects a case. */
export interface DecisionNode extends NodeGuards {
  kind: 'decision'
  agent: string
  task: string
  outputSchema: JsonSchema
  store: string
  /** Field of the structured output whose String value selects `cases`. */
  routeField?: string
  cases: Record<string, string | string[]>
  default?: string | string[]
  timeoutMs?: number
  retry?: number
  onError?: OnErrorPolicy
}

/** Deterministic predicate branch. */
export interface BranchNode extends NodeGuards {
  kind: 'branch'
  if: string
  then: string | string[]
  else?: string | string[]
}

export interface SequenceNode extends NodeGuards {
  kind: 'sequence'
  nodes: (string | FlowNode)[]
}

export interface ParallelNode extends NodeGuards {
  kind: 'parallel'
  branches: (string | FlowNode)[][]
}

export interface MapNode extends NodeGuards {
  kind: 'map'
  items: string
  as: string
  forEach: (string | FlowNode)[]
}

export interface LoopNode extends NodeGuards {
  kind: 'loop'
  body: (string | FlowNode)[]
  until?: string
  maxIter: number
  /** What to do when maxIter is reached without satisfying until. */
  onExhausted?: 'continue' | 'fail'
}

export interface SetNode extends NodeGuards {
  kind: 'set'
  assign: Record<string, string>
}

/** Append a structured object to an array state key (accumulation). */
export interface PushNode extends NodeGuards {
  kind: 'push'
  into: string
  value: Record<string, string>
}

export interface EmitNode extends NodeGuards {
  kind: 'emit'
  event: string
  payload?: Record<string, string>
}

export interface BreakNode extends NodeGuards {
  kind: 'break'
}

/** Fail the run with an explicit message (stopReason 'failed'). */
export interface FailNode extends NodeGuards {
  kind: 'fail'
  message: string
}

/**
 * Deterministic step: a plain function with a narrow API. It is NOT "writing
 * the flow in code" — control flow stays in the graph; this node only computes.
 */
export interface CodeNode extends NodeGuards {
  kind: 'code'
  /**
   * Inline body (a function body with `return`, compiled in-process) or a
   * module inside the flow directory exporting a default function.
   */
  run: string | { module: string }
  /** State key that receives the function's `value` result (if it returns one). */
  store?: string
  /** Cooperative timeout for async bodies (default 5s, clamped by the plugin). */
  timeoutMs?: number
  onError?: OnErrorPolicy
}

/**
 * Deterministic external step: spawn an executable directly (no shell) and
 * store its stdout (JSON by default) in state. External side effects must
 * dedupe by `DSH_WORKFLOW_IDEMPOTENCY_KEY` — resume is at-least-once.
 */
export interface CommandNode extends NodeGuards {
  kind: 'command'
  /** Executable path or PATH-resolved name (no shell). */
  run: string
  /** Arguments (templates rendered against state/item/loopIndex). */
  args?: string[]
  /** Working directory (template; relative values resolve against the flow dir). */
  cwd?: string
  /** Extra environment variables (templates). */
  env?: Record<string, string>
  /** How to parse stdout when `store` is set. Default `json`. */
  parse?: 'json' | 'text'
  /** State key receiving the parsed value (omit if output is unused). */
  store?: string
  timeoutMs?: number
  /** Template for the idempotency key (default `<flowId>:<runId>:<nodeId>`). */
  idempotencyKey?: string
  /** Static files/folders (relative to the flow dir, or absolute) hashed into the flow bundle. */
  dependencies?: string[]
  /** Run this command under the DSH process sandbox. Omit for trusted host execution. */
  sandbox?: 'read-only' | 'workspace-write'
  onError?: OnErrorPolicy
}

/** Call another static flow as a nested subflow (its own agents/config). */
export interface FlowCallNode extends NodeGuards {
  kind: 'flow'
  /** Flow name (built-in), sibling directory name, or path relative to this flow. */
  flow: string
  /** Input values (templates); defaults to `{}`. */
  input?: Record<string, unknown>
  /** Start with a copy of the parent state and merge the child's final state back. */
  inheritState?: boolean
  /** State key receiving the child's final state. */
  store?: string
  onError?: OnErrorPolicy
}

export type FlowNode =
  | AgentNode
  | DecisionNode
  | BranchNode
  | SequenceNode
  | ParallelNode
  | MapNode
  | LoopNode
  | SetNode
  | PushNode
  | EmitNode
  | BreakNode
  | FailNode
  | CodeNode
  | CommandNode
  | FlowCallNode

/** One declarative workflow. */
export interface FlowSpec {
  name: string
  description?: string
  /** Explicit local dependencies hashed into the flow bundle (code/tool asset fallback). */
  dependencies?: string[]
  state: StateShape
  defaults?: {
    timeoutMs?: number
    runTimeoutMs?: number
    /** Token budget for member-agent calls in this run (child flows track their own). */
    maxTokens?: number
    /** Sidebar visibility for member sessions; agents may override. Default `hidden`. */
    visibility?: 'listed' | 'hidden'
    /** Transcript copies into the run directory; agents may override. Default `run`. */
    transcript?: 'none' | 'run'
  }
  onError?: OnErrorPolicy
  /** Path templates (rendered with {state, flowId, runId}) of output files the
   * engine collects to `outputDir/<runId>/` after the run. */
  outputs?: string[]
  /** Optional shared working directory template for all member agents in this
   * flow (rendered with {state, flowId, runId}, resolved against the workspace
   * root if relative). When set, member sessions use this directory as cwd
   * instead of their isolated per-agent workspace, so they can cooperate on
   * project files without `danger-full-access`. The flow author is responsible
   * for choosing an appropriate sandbox mode for these agents. */
  sharedWorkspace?: string
  /** Optional final-state contract (validated after a completed run). */
  returns?: StateShape
  /** Optional declared capability constraints for this flow. Omitted fields are derived. */
  capabilities?: CapabilityDeclaration
  entry: string
  nodes: Record<string, FlowNode>
}

/** Task-approval policy: auto asks only for engine-level privilege; task always; none never. */
export type ApprovalPolicy = 'auto' | 'task' | 'none'

/** Optional author-declared capability constraints. */
export interface CapabilityDeclaration {
  /** Default `auto`: ask only when the flow contains host commands or code nodes. */
  approval?: ApprovalPolicy
  /** Whether this flow may use `code` nodes (JS execution). */
  code?: boolean
  /** Which command-node trust levels are allowed. */
  commands?: 'none' | 'sandboxed' | 'host'
  /** Restrict agent model routes to this set of `"provider/model"` names. */
  models?: string[]
}

export interface CapabilityManifest {
  version: 1
  flow: string
  approval: ApprovalPolicy
  agents: Array<{
    flow: string
    id: string
    model: string
    sandbox: SandboxMode | 'default'
    allowTools?: string[]
    denyTools?: string[]
    writeRoots?: string[]
    toolPlugins: number
    skills: number
  }>
  models: string[]
  commands: { host: string[]; sandboxed: string[] }
  codeNodes: number
  tools: { unrestricted: boolean; names: string[]; plugins: number; skills: number }
  network: { modelApi: boolean; web: boolean }
  writes: { sharedWorkspaces: string[]; outputs: string[]; agentRoots: string[] }
  limits: { runTimeoutMs?: number; maxTokens?: number }
  declaration?: CapabilityDeclaration
  subflows?: CapabilityManifest[]
}

/** Audit record of the task-level approval decision. */
export interface TaskApprovalInfo {
  /** Effective decision for this run. */
  mode: 'task' | 'none'
  /** Declared policy (auto/task/none). */
  policy: ApprovalPolicy
  required: boolean
  allowed: boolean
  source: 'user' | 'cache' | 'not-required' | 'unattended'
  manifestHash: string
  approvedAt?: string
}

/** The three sandbox modes the platform defines (`sandbox/mode` values). */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** Token usage reported by DSH session assistant events. */
export interface AgentUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
}

/** One agent's configuration (single source of truth for runtime + materialization). */
export interface AgentConfig {
  id: string
  /** Inline persona text. Exactly one of `persona` / `personaRef` is required. */
  persona?: string
  /** Name under the flow's `personas/<name>.md` (resolved by the loader, hashed
   * into the flow bundle). Exactly one of `persona` / `personaRef` is required. */
  personaRef?: string
  /**
   * Sidebar visibility of this agent's session. `hidden` marks the session with
   * DSH's `origin: 'subagent'`, which keeps it out of every workspace bucket
   * (including "Ungrouped"); the transcript is still persisted on disk.
   * Default: the flow's `defaults.visibility`, else the plugin default `hidden`.
   */
  visibility?: 'listed' | 'hidden'
  /**
   * Also write the session transcript to `runs/<runId>/agents/<agentId>.jsonl`
   * (a durable per-run copy; the session store keeps its own record either way).
   * Default: the flow's `defaults.transcript`, else the plugin default `run`.
   */
  transcript?: 'none' | 'run'
  /** Absolute paths to ESM plugin-module files (e.g. `D:\\tools\\my-tool.js`) that
   * export a Cordis plugin (apply) and are loaded into this agent's scope. */
  tools?: string[]
  /** Absolute paths to skill folders (each directly containing SKILL.md); the
   * engine scans their parent as a skill root, isolated from default skills. */
  skills?: string[]
  /** Inherited tool allowlist for this agent's scope (preset/global tools). */
  allowTools?: string[]
  /** Inherited tool denylist for this agent's scope (preset/global tools). */
  denyTools?: string[]
  /** When set, file mutation tools may only write under these paths (relative
   * to the agent cwd, globs allowed); process tools are denied for this agent. */
  workspaceWriteRoots?: string[]
  promptSections?: { name: string; order: number; text: string }[]
  /** Optional per-agent sandbox override seeded onto the agent session at
   * materialization (mirrors the platform's `source: 'delegation'` events).
   * `danger-full-access` bypasses confinement — browser/playwright skills need
   * it because piped child spawns (stdio:'pipe') fail with EPERM under a
   * restricted token. Opt-in per agent; default is the deployment policy. */
  sandbox?: SandboxMode
  model: { provider: string; model: string }
  memory: 'session' | 'none'
  maxTokens?: number
  presetId?: string
}

export type AgentsConfig = Record<string, AgentConfig>

/** Engine config from cordis.patch.yml. */
export interface EngineConfig {
  defaultTimeoutMs?: number
  maxTimeoutMs?: number
  runTimeoutMs?: number
  defaultExample?: string
  maxResultChars?: number
  leaseTtlMs?: number
  leaseHeartbeatMs?: number
  /** Run budgets at or above this threshold auto-select a managed background job. */
  autoBackgroundThresholdMs?: number
}

/** Execution stack frame (serializable for checkpoint/resume). */
export type Frame =
  | { type: 'seq'; refs: (string | FlowNode)[]; index: number; checkpoint: boolean; scope?: string }
  | { type: 'loop'; body: (string | FlowNode)[]; iter: number; maxIter: number; until?: string; onExhausted?: 'continue' | 'fail'; scope?: string }
  | { type: 'map'; items: unknown[]; index: number; as: string; forEach: (string | FlowNode)[]; scope?: string }

/** Checkpoint payload persisted after each node / loop round. */
export interface Checkpoint {
  flowId: string
  runId: string
  specHash: string
  state: Record<string, unknown>
  lastNodeId: string | null
  stack: Frame[]
  agentSessions: Record<string, string>
}

/** Terminal outcome of one run. */
export type StopReason = 'completed' | 'paused' | 'cancelled' | 'failed' | 'error'

/** run_workflow tool result. */
export interface RunWorkflowResult {
  stopReason: StopReason
  runId: string
  result?: unknown
  outputs?: { from: string; to: string }[]
  error?: { node: string; message: string; checkpointPath: string }
  /** Actionable next step, set for `paused` (how to resume) and `cancelled`. */
  message?: string
  /** Checkpoint backing a paused run, so a caller can inspect or resume it. */
  checkpointPath?: string
  /** Per-agent transcript copies written under `runs/<runId>/agents/` (agentId → path). */
  transcripts?: Record<string, string>
  /** Current descendant child runs (flattened, all depths). */
  children?: RunChildSummary[]
}

export interface RunChildSummary {
  parentFlow: string
  parentRunId: string
  flow: string
  runId: string
  stopReason: StopReason
  outputs?: { from: string; to: string }[]
  transcripts?: Record<string, string>
  error?: { node: string; message: string; checkpointPath?: string }
}

/** Immediate result of a `background: true` call. */
export interface RunWorkflowStarted {
  stopReason: 'started'
  runId: string
  jobId: string
  message: string
  capabilities: CapabilityManifest
  approval: TaskApprovalInfo
}

/** Host-facing service exposed as `ctx.workflowTasks`. */
export interface WorkflowEngineService {
  list(): Promise<string[]>
  run(
    args: Record<string, unknown>,
    options?: { agent?: unknown; signal?: AbortSignal },
  ): Promise<string>
}

/** One external file a flow depends on (code module or persona), by content. */
export interface BundleFile {
  /** Path relative to the flow directory, POSIX separators. */
  file: string
  /** sha256 of the file's bytes. */
  sha256: string
  bytes: number
}

/** Environment for template/predicate evaluation. */
export interface EvalEnv {
  state: Record<string, unknown>
  item?: unknown
  loopIndex?: number
  [key: string]: unknown
}

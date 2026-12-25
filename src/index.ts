/**
 * @deepseek-ai/dsh-workflow-engine — declarative multi-agent workflow engine.
 * @module @deepseek-ai/dsh-workflow-engine
 */

import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { AgentUsage, CapabilityManifest, Checkpoint, EngineConfig, EvalEnv, FlowCallNode, RunChildSummary, RunWorkflowResult, RunWorkflowStarted, SandboxMode, StopReason, TaskApprovalInfo, WorkflowEngineService } from './types.ts'
import { loadFlow, listBuiltins, resolveSubflowDir, type LoadedFlow } from './engine/loader.ts'
import { materializeAgents } from './engine/materialize.ts'
import { collectOutputs } from './engine/collect.ts'
import { AgentRunner, type ParentScope } from './engine/spawn.ts'
import { createMonitor, type WorkflowMonitor } from './engine/monitor.ts'
import { runOrchestrator, type OrchestratorHooks, type SubflowRunOutcome } from './engine/orchestrator.ts'
import type { Frame } from './types.ts'
import { hashSpec, parseCheckpoint, resumeAllowed, serializeCheckpoint, atomicWriteFile } from './engine/checkpoint.ts'
import { assertSafeId, validateStateAgainstShape } from './engine/validate.ts'
import { defaultReaders } from './engine/readers.ts'
import type { AgentPresetsLike } from './engine/preset-mount.ts'
import { resolveEngineConfig, type ResolvedConfig } from './engine/config.ts'
import { acquireLease, type Lease } from './engine/lease.ts'
import { backgroundJobs, outcomeOf, runWithAutoResume, truncate, type JobOutcomeLike } from './engine/background.ts'
import { buildCapabilityManifest, capabilityManifestHash, resolveTaskApproval } from './engine/capabilities.ts'
import { ensureTaskApproval, TaskApprovalCache, type ApprovalServiceLike } from './engine/approval.ts'
import { CodeFailError, executeCodeNode, type CodeNodeApi } from './engine/code.ts'
import { getPath } from './engine/path.ts'
import { renderTemplate } from './engine/template.ts'
import { writeTranscript } from './engine/transcript.ts'
import { executeCommand, resolveCommandExecutable } from './engine/command.ts'
import { refreshProjectMarker, resolveSharedWorkspace, snapshotWorkspace } from './engine/workspace.ts'
import {
  readRunMetadata,
  runMetaPath,
  summarizeResult,
  summaryPath,
  writeRunMetadata,
  writeRunSummary,
  type RunMetadata,
  type RunStatus,
  type RunSummary,
  type TranscriptEntry,
} from './engine/run-meta.ts'

export const name = '@deepseek-ai/dsh-workflow-engine'
export const inject = ['tools', 'agents']

/** Read from package.json so materialized snapshots and logs carry the real version. */
const PLUGIN_VERSION = (createRequire(import.meta.url)('../package.json') as { version: string }).version

/** How many automatic resumes a background run may perform. */
const MAX_AUTO_RESUME = 3

/** Minimal `sandboxPolicy` surface (0.2.x): workspace root + explicit session override. */
interface SandboxPolicyLike {
  resolve(request?: { session?: Session }): { workspaceRoot: string }
  overrideOf?(session: Session): SandboxMode | undefined
}

interface SandboxLike {
  confine(
    argv: readonly string[],
    policy: { mode: 'read-only' | 'workspace-write'; workspaceRoot: string; sessionId?: unknown },
    signal?: AbortSignal,
  ): Promise<{ argv: string[]; enforcement: 'full' | 'partial' }>
}

export interface Config extends EngineConfig {}

function clampTimeout(ms: number | undefined, def: number, max: number): number {
  if (ms === undefined || !(ms > 0)) return def
  return Math.min(Math.max(ms, 1), max)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function newRunId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Resolve the workspace root: session cwd first, then the sandbox policy root. */
function resolveWorkspaceRoot(ctx: Context, exec: ToolRunContext): string {
  const cwd = exec.agent?.session.header.cwd
  if (cwd !== undefined && cwd !== '') return cwd
  const policy = ctx.get('sandboxPolicy') as SandboxPolicyLike | undefined
  const root = policy?.resolve(exec.agent === undefined ? undefined : { session: exec.agent.session }).workspaceRoot
  if (root !== undefined && root !== '') return root
  throw new Error(
    'run_workflow: the session has no working directory (cwd) and no sandbox workspace root is available; '
    + 'open the session in a workspace first',
  )
}

/** Parent scope inherited by every member agent of this run (preset, lineage, sandbox). */
function resolveParentScope(ctx: Context, exec: ToolRunContext): ParentScope | undefined {
  const parent = exec.agent
  if (parent === undefined) return undefined
  const presets = ctx.get('agentPresets') as AgentPresetsLike | undefined
  const preset = presets?.composedPreset?.(parent.ctx)
    ?? (parent.session.header as unknown as { agentPreset?: string }).agentPreset
  const sandbox = (ctx.get('sandboxPolicy') as SandboxPolicyLike | undefined)?.overrideOf?.(parent.session)
  return { preset, sessionId: parent.session.id, sandbox }
}

function runLeasePath(workspaceRoot: string, flowId: string, runId: string): string {
  return join(workspaceRoot, flowId, 'runs', runId, 'lease.json')
}

export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveEngineConfig(config)
  const taskApprovals = new TaskApprovalCache()

  ctx.tools.register(defineTool({
    name: 'run_workflow',
    description:
      'Run a declarative multi-agent workflow inside the current DSH host (no separate host process). ' +
      'Built-in flows are ALWAYS available by their bare name (e.g. flow: "task-decomposition") — do NOT search the ' +
      'filesystem for them and do NOT prefix them with ./ or a path; only use an absolute/workspace-relative path for ' +
      'flows YOU authored. flow: "list" returns the available built-in flow names. ' +
      'Supports serial/parallel/conditional/loop orchestration, schema-validated decision agents, checkpoint ' +
      'pause-resume by runId, per-agent memory, and collected report outputs. Long workflows return "paused" with a ' +
      'runId when runTimeoutMs elapses; resume with the same flow and resumeRunId. ' +
      'Long runs are automatically registered as managed background jobs when their run budget reaches ' +
      'autoBackgroundThresholdMs; set background:false to force the current turn, true to force a job, or ' +
      'background:"auto" to request automatic selection. Task approval is requested before start only when the ' +
      'manifest requires engine-level privilege (a host-trusted command or code node), or the flow declares ' +
      'capabilities.approval:"task"; resuming in the same host/session reuses that grant. ' +
      'When the user describes a task in natural language, map it onto the flow\'s input fields; if unsure of the ' +
      'field names, read the flow\'s flow.spec.js (its description declares the required/optional input contract).',
    parameters: {
      flow: { type: 'string', description: 'Path to a flow directory or a built-in name. Default: configured defaultExample.' },
      input: { type: 'object', additionalProperties: true, description: 'Initial run-state input, validated against the spec state shape. A string value "@file:<path>" imports that file\'s content.' },
      resumeRunId: { type: 'string', description: 'Resume a paused/interrupted run by its id.' },
      resumeStrict: { type: 'boolean', description: 'Resume even when the spec changed (default false).' },
      outputDir: { type: 'string', description: 'Directory the flow\'s declared outputs are copied to (absolute or relative to the session workspace). Default: <workspace>/<flowId>/output.' },
      background: {
        description: 'false: hold the current turn; true or "background": force a managed background job; "auto" or omitted: choose a managed background job when the run budget is at least autoBackgroundThresholdMs. Jobs need a positive run budget.',
        oneOf: [
          { type: 'boolean' },
          { type: 'string', enum: ['auto', 'foreground', 'background'] },
        ],
      },
      autoResume: { type: 'integer', description: 'Background only: automatically resume a paused run up to this many times (0-3, default 0). Each resume spends a fresh budget window, so it also bounds token spend.' },
      takeover: { type: 'boolean', description: 'Take over an expired run lease left by a crashed process. Fails while the lease is still live.' },
      inspect: { type: 'boolean', description: 'Return the derived capability manifest for the flow instead of starting a run or asking approval.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: (args, exec) => runWorkflow(ctx, resolved, args as WorkflowArgs, exec, taskApprovals),
  }))

  const service: WorkflowEngineService = {
    list: () => listBuiltins(),
    run: (args, options) => runWorkflow(
      ctx,
      resolved,
      args as WorkflowArgs,
      {
        agent: options?.agent as Agent | undefined,
        signal: options?.signal ?? new AbortController().signal,
        callId: undefined,
        rootCallId: undefined,
      } as unknown as ToolRunContext,
      taskApprovals,
    ),
  }
  ctx.provide('workflowTasks', service)
}

interface WorkflowArgs {
  flow?: unknown
  input?: unknown
  resumeRunId?: unknown
  resumeStrict?: unknown
  outputDir?: unknown
  background?: unknown
  autoResume?: unknown
  takeover?: unknown
  inspect?: unknown
}

interface ParsedArgs {
  flowRef?: string
  input?: Record<string, unknown>
  resumeRunId?: string
  resumeStrict: boolean
  outputDir?: string
  backgroundMode: 'auto' | 'foreground' | 'background'
  autoResume: number
  takeover: boolean
  inspect: boolean
}

function parseArgs(args: WorkflowArgs): ParsedArgs {
  const autoResumeRaw = typeof args.autoResume === 'number' && Number.isFinite(args.autoResume) ? Math.trunc(args.autoResume) : 0
  return {
    flowRef: typeof args.flow === 'string' && args.flow !== '' ? args.flow : undefined,
    input: (args.input ?? undefined) as Record<string, unknown> | undefined,
    resumeRunId: typeof args.resumeRunId === 'string' && args.resumeRunId !== '' ? args.resumeRunId : undefined,
    resumeStrict: args.resumeStrict === true,
    outputDir: typeof args.outputDir === 'string' && args.outputDir !== '' ? args.outputDir : undefined,
    backgroundMode: args.background === true || args.background === 'background'
      ? 'background'
      : args.background === false || args.background === 'foreground' ? 'foreground' : 'auto',
    autoResume: Math.min(Math.max(autoResumeRaw, 0), MAX_AUTO_RESUME),
    takeover: args.takeover === true,
    inspect: args.inspect === true,
  }
}

/** Everything one run needs from its caller (foreground turn vs background job). */
interface RunControl {
  signal: AbortSignal
  /** Resume the persisted run id instead of starting a fresh one. */
  resume: boolean
  onPhase?: (title: string) => void
  onLog?: (line: string) => void
  /** Parent scope inherited by member agents (preset/lineage/sandbox). */
  parent?: ParentScope
  /** Run/phase/member status events for the calling session, when there is one. */
  monitor?: WorkflowMonitor | null
  /** Child-run linkage and shared-budget pause signal. */
  parentRunId?: string
  parentFlow?: string
  invocationKey?: string
  generation?: number
  internal?: boolean
  pauseSignal?: AbortSignal
  sharedBudget?: boolean
  subflowDepth?: number
  /** Shared-project leases across this run tree (owned by the top-level run). */
  projectLocks?: ProjectLockRegistry
  /** Task-level approval record propagated to child-run metadata. */
  approval?: TaskApprovalInfo
}

interface ProjectLockRegistry {
  leases: Map<string, Lease>
  pending: Map<string, Promise<void>>
}

async function runWorkflow(
  ctx: Context,
  resolved: ResolvedConfig,
  args: WorkflowArgs,
  exec: ToolRunContext,
  taskApprovals: TaskApprovalCache,
): Promise<string> {
  const parsed = parseArgs(args)
  let runId: string | null = parsed.resumeRunId ?? null
  try {
    if (parsed.flowRef === 'list') {
      const builtins = await listBuiltins()
      return truncate(JSON.stringify({ stopReason: 'completed', runId: null, result: { builtins } }, null, 2), resolved.maxResultChars)
    }
    const workspaceRoot = resolveWorkspaceRoot(ctx, exec)
    const loaded = await loadFlow({
      flow: parsed.flowRef,
      defaultName: resolved.defaultExample,
      input: parsed.input,
      baseDir: workspaceRoot,
      validateInput: !parsed.inspect,
    })
    if (parsed.resumeRunId !== undefined) {
      const err = assertSafeId('resumeRunId', parsed.resumeRunId)
      if (err !== null) throw new Error(`run_workflow: ${err}`)
      const resumeMeta = await readRunMetadata(runMetaPath(workspaceRoot, loaded.spec.name, parsed.resumeRunId))
      if (resumeMeta?.internal === true || resumeMeta?.parentRunId !== undefined) {
        throw new Error(`resume: run ${parsed.resumeRunId} is an internal subflow run; resume its parent run instead`)
      }
    }

    const capabilities = buildCapabilityManifest(loaded.spec, loaded.agents, loaded.subflows)
    const manifestHash = capabilityManifestHash(capabilities)
    const approvalMode = resolveTaskApproval(capabilities)
    if (parsed.inspect) {
      return truncate(JSON.stringify({
        stopReason: 'completed',
        runId: parsed.resumeRunId ?? null,
        flowId: loaded.spec.name,
        capabilities,
        approval: {
          policy: capabilities.approval,
          mode: approvalMode,
          required: approvalMode === 'task',
          manifestHash,
        },
      }, null, 2), resolved.maxResultChars)
    }

    const resolvedRunId = parsed.resumeRunId ?? newRunId()
    runId = resolvedRunId
    const approval = await ensureTaskApproval({
      manifest: capabilities,
      runId: resolvedRunId,
      agent: exec.agent,
      approval: ctx.get('approval') as ApprovalServiceLike | undefined,
      signal: exec.signal,
      callId: exec.callId,
      cache: taskApprovals,
    })
    const budget = loaded.spec.defaults?.runTimeoutMs ?? resolved.runTimeoutMs
    const background = shouldUseBackground(
      parsed.backgroundMode,
      budget,
      resolved.autoBackgroundThresholdMs,
      backgroundJobs(ctx) !== undefined,
    )
    if (background) {
      const started = await startBackground(
        ctx, resolved, loaded, workspaceRoot, parsed, exec, resolvedRunId, capabilities, approval,
      )
      return truncate(JSON.stringify(started, null, 2), resolved.maxResultChars)
    }

    const lease = await acquireLease({
      path: runLeasePath(workspaceRoot, loaded.spec.name, resolvedRunId),
      runId: resolvedRunId,
      owner: `manual:${process.pid}`,
      takeover: parsed.takeover,
      ttlMs: resolved.leaseTtlMs,
      heartbeatMs: resolved.leaseHeartbeatMs,
    })
    try {
      const result = await executeRun(ctx, resolved, loaded, workspaceRoot, parsed, resolvedRunId, {
        signal: exec.signal,
        resume: parsed.resumeRunId !== undefined,
        parent: resolveParentScope(ctx, exec),
        monitor: exec.agent ? createMonitor(exec.agent.session, resolvedRunId) : null,
        approval,
      })
      return truncate(JSON.stringify(result, null, 2), resolved.maxResultChars)
    } finally {
      await lease.release()
    }
  } catch (error) {
    return truncate(JSON.stringify({
      stopReason: 'error',
      runId: runId ?? parsed.resumeRunId ?? null,
      error: { node: 'run_workflow', message: messageOf(error), checkpointPath: '' },
    }, null, 2), resolved.maxResultChars)
  }
}

function shouldUseBackground(
  mode: 'auto' | 'foreground' | 'background',
  budget: number,
  thresholdMs: number,
  jobsAvailable: boolean,
): boolean {
  if (mode === 'background') return true
  if (mode === 'foreground') return false
  return jobsAvailable && budget > 0 && budget >= thresholdMs
}

/** Register the run as an owned `ctx.jobs` job and return immediately. */
async function startBackground(
  ctx: Context,
  resolved: ResolvedConfig,
  loaded: LoadedFlow,
  workspaceRoot: string,
  parsed: ParsedArgs,
  exec: ToolRunContext,
  runId: string,
  capabilities: CapabilityManifest,
  approval: TaskApprovalInfo,
): Promise<RunWorkflowStarted> {
  const jobs = backgroundJobs(ctx)
  if (jobs === undefined) {
    throw new Error('run_workflow: background jobs unavailable — load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs in this composition')
  }
  const flowId = loaded.spec.name
  const budget = loaded.spec.defaults?.runTimeoutMs ?? resolved.runTimeoutMs
  if (!(budget > 0)) {
    throw new Error(
      'run_workflow: background runs need a positive run budget — set the flow\'s defaults.runTimeoutMs '
      + 'or the plugin runTimeoutMs (both are 0, which means "no budget" and would let a background run burn tokens unsupervised)',
    )
  }

  const lease = await acquireLease({
    path: runLeasePath(workspaceRoot, flowId, runId),
    runId,
    owner: `background:${process.pid}`,
    takeover: parsed.takeover,
    ttlMs: resolved.leaseTtlMs,
    heartbeatMs: resolved.leaseHeartbeatMs,
  })

  let jobId: string
  const parent = resolveParentScope(ctx, exec)
  const monitor = exec.agent ? createMonitor(exec.agent.session, runId) : null
  try {
    jobId = jobs.start({
      kind: 'workflow-engine',
      label: `${flowId}${parsed.resumeRunId === undefined ? '' : ' (resume)'}`,
      owner: exec.agent?.session.id,
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
      run: (job) => {
        const controller = new AbortController()
        let settled: Promise<JobOutcomeLike>
        try {
          settled = (async (): Promise<JobOutcomeLike> => {
            try {
              job.updateProgress('running')
              const result = await runWithAutoResume(
                attempt => executeRun(ctx, resolved, loaded, workspaceRoot, parsed, runId, {
                  signal: controller.signal,
                  resume: parsed.resumeRunId !== undefined || attempt > 0,
                  parent,
                  monitor,
                  onPhase: title => job.updateProgress(title),
                  onLog: line => job.append(line, { channel: 'log' }),
                  approval,
                }),
                parsed.autoResume,
                (attempt) => job.append(`paused; auto-resume ${attempt}/${parsed.autoResume}`, { channel: 'log' }),
              )
              job.updateProgress(result.stopReason)
              return outcomeOf(result, resolved.maxResultChars)
            } catch (error) {
              return { status: 'failed', detail: messageOf(error) }
            } finally {
              await lease.release()
            }
          })()
        } catch (error) {
          void lease.release()
          throw error
        }
        return {
          cancel: (reason?: string) => controller.abort(reason ?? 'background run killed'),
          done: settled,
        }
      },
    })
  } catch (error) {
    await lease.release()
    throw new Error(`run_workflow: could not start the background job: ${messageOf(error)}`)
  }

  return {
    stopReason: 'started',
    runId,
    jobId,
    message: `run ${runId} started in the background as job ${jobId}; check it with job_output, stop it with job_kill`,
    capabilities,
    approval,
  }
}

/** Load, checkpoint, orchestrate, dispose, collect — one run attempt. */
async function executeRun(
  ctx: Context,
  resolved: ResolvedConfig,
  loaded: LoadedFlow,
  workspaceRoot: string,
  parsed: ParsedArgs,
  runId: string,
  control: RunControl,
): Promise<RunWorkflowResult> {
  const flowId = loaded.spec.name
  const checkpointPath = join(workspaceRoot, flowId, 'runs', runId, 'checkpoint.json')
  const metaPath = runMetaPath(workspaceRoot, flowId, runId)
  const summaryFile = summaryPath(workspaceRoot, flowId, runId)
  const nowIso = (): string => new Date().toISOString()
  let runTimer: NodeJS.Timeout | undefined
  const clearRunTimer = (): void => { if (runTimer !== undefined) { clearTimeout(runTimer); runTimer = undefined } }
  let runMeta: RunMetadata | undefined
  const projectLocks: ProjectLockRegistry = control.projectLocks ?? { leases: new Map(), pending: new Map() }
  const ownsProjectLocks = control.projectLocks === undefined
  const acquiredProjects: string[] = []
  const runUsage: AgentUsage = {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0,
  }
  const tokenBudget = loaded.spec.defaults?.maxTokens
  try {
  const existingMeta = await readRunMetadata(metaPath)
  if (existingMeta?.usage !== undefined) Object.assign(runUsage, existingMeta.usage)
    const attempt = control.resume ? (existingMeta?.attempt ?? 0) + 1 : 1
    const transcriptManifest: TranscriptEntry[] = [...(existingMeta?.transcriptManifest ?? [])]
    runMeta = {
      ...(existingMeta ?? {}),
      flowId,
      runId,
      status: 'running',
      attempt,
      startedAt: existingMeta?.startedAt ?? nowIso(),
      updatedAt: nowIso(),
      checkpointPath,
      transcriptManifest,
      capabilities: buildCapabilityManifest(loaded.spec, loaded.agents, loaded.subflows),
      ...(control.approval === undefined ? {} : { approval: control.approval }),
      ...(control.parentRunId !== undefined ? { parentRunId: control.parentRunId } : {}),
      ...(control.parentFlow !== undefined ? { parentFlow: control.parentFlow } : {}),
      ...(control.invocationKey !== undefined ? { invocationKey: control.invocationKey } : {}),
      ...(control.generation !== undefined ? { generation: control.generation } : {}),
      ...(control.internal !== undefined ? { internal: control.internal } : {}),
    }
    delete runMeta.stopReason
    delete runMeta.finishedAt
    delete runMeta.error
    delete runMeta.artifacts
    delete runMeta.artifactsTruncated
    delete runMeta.outputs
    await writeRunMetadata(metaPath, runMeta)
    await materializeAgents(loaded.agents, { workspaceRoot, flowId, pluginVersion: PLUGIN_VERSION })

    const monitor = control.monitor ?? null
    const specHash = hashSpec(loaded.spec, loaded.agents, loaded.bundle)
    monitor?.runStart(loaded.name)

    let initialState: Record<string, unknown> = { ...(loaded.input ?? {}) }
    let restore: { lastNodeId: string | null; stack: Frame[] } | undefined
    let seedSessions: Record<string, string> | undefined
    if (control.resume) {
      let checkpointText: string
      try {
        checkpointText = await readFile(checkpointPath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error(
            `resume: run ${runId} has no checkpoint (it may have paused before its first node completed); `
            + 're-run without resumeRunId',
          )
        }
        throw error
      }
      const cp = parseCheckpoint(checkpointText)
      if (cp.flowId !== flowId) throw new Error(`resume: runId ${runId} belongs to flow "${cp.flowId}", not "${flowId}"`)
      if (!resumeAllowed(cp, specHash, parsed.resumeStrict)) {
        throw new Error('resume: the flow spec or agents changed; pass resumeStrict=true to force')
      }
      initialState = cp.state
      restore = { lastNodeId: cp.lastNodeId, stack: cp.stack }
      seedSessions = cp.agentSessions
    }

    const transcriptCounts = new Map<string, number>()
    const writeAgentTranscript = async (agentId: string, session: Session): Promise<void> => {
      const n = (transcriptCounts.get(agentId) ?? 0) + 1
      transcriptCounts.set(agentId, n)
      const stem = n === 1 ? agentId : `${agentId}-${n}`
      const dir = join(workspaceRoot, flowId, 'runs', runId, 'agents', `attempt-${attempt}`)
      const file = await writeTranscript(dir, stem, session)
      transcriptManifest.push({ attempt, agent: agentId, invoke: n, file })
      const key = `attempt-${attempt}/${agentId}${n === 1 ? '' : `#${n}`}`
      const line = `[workflow:${flowId}] transcript ${key} → ${file}`
      control.onLog?.(line)
      console.log(line)
    }
    const sharedWorkspace = await resolveSharedWorkspace(
      loaded.spec.sharedWorkspace, initialState, flowId, runId, workspaceRoot,
    )
    if (sharedWorkspace !== undefined && !projectLocks.leases.has(sharedWorkspace)) {
      let pending = projectLocks.pending.get(sharedWorkspace)
      if (pending === undefined) {
        const created = (async () => {
          const lease = await acquireLease({
            path: join(sharedWorkspace, '.dsh-workflow-project.lock'),
            runId,
            owner: `project:${process.pid}`,
            takeover: parsed.takeover,
            ttlMs: resolved.leaseTtlMs,
            heartbeatMs: resolved.leaseHeartbeatMs,
          })
          projectLocks.leases.set(sharedWorkspace, lease)
          acquiredProjects.push(sharedWorkspace)
          try {
            await refreshProjectMarker(workspaceRoot, sharedWorkspace, flowId, runId)
          } catch (error) {
            const line = `[workflow:${flowId}] project marker refresh failed: ${messageOf(error)}`
            control.onLog?.(line)
            console.log(line)
          }
        })()
        pending = created.finally(() => { projectLocks.pending.delete(sharedWorkspace) })
        projectLocks.pending.set(sharedWorkspace, pending)
      }
      try {
        await pending
      } catch (error) {
        throw new Error(`shared workspace ${sharedWorkspace} is busy: ${messageOf(error)}`)
      }
    }
    const runner = new AgentRunner(ctx, flowId, runId, workspaceRoot, control.parent, seedSessions, {
      defaultVisibility: loaded.spec.defaults?.visibility,
      defaultTranscript: loaded.spec.defaults?.transcript,
      agents: loaded.agents,
      memberCwd: sharedWorkspace,
      onTranscript: async (agentId, _config, session) => writeAgentTranscript(agentId, session),
    })
    let seq = 0

    const saveCheckpoint = async (snapshot: { lastNodeId: string | null; stack: Frame[]; state: Record<string, unknown> }): Promise<void> => {
      const cp: Checkpoint = {
        flowId, runId, specHash,
        state: snapshot.state,
        lastNodeId: snapshot.lastNodeId,
        stack: snapshot.stack,
        agentSessions: runner.sessionMap(),
      }
      await mkdir(dirname(checkpointPath), { recursive: true })
      await atomicWriteFile(checkpointPath, serializeCheckpoint(cp))
    }

    // Initial checkpoint: the orchestrator only checkpoints after a node finishes,
    // so a pause inside the very first node must still leave a resumable run.
    if (!control.resume) {
      await saveCheckpoint({
        lastNodeId: null,
        stack: [{ type: 'seq', refs: [loaded.spec.entry], index: 0, checkpoint: false, scope: 'root' }],
        state: initialState,
      })
    }

    // Arm the run-level time budget: the wall-clock timer aborts the in-flight
    // agent so a pause interrupts work instead of waiting for the node to end.
    const runAbort = new AbortController()
    const runBudget = control.sharedBudget === true ? 0 : (loaded.spec.defaults?.runTimeoutMs ?? resolved.runTimeoutMs)
    if (runBudget > 0) {
      runTimer = setTimeout(() => runAbort.abort(), runBudget)
    }
    const pauseSignal = control.pauseSignal
    const isRunPaused = (): boolean => runAbort.signal.aborted || pauseSignal?.aborted === true
    const nodeSignal = (): AbortSignal => AbortSignal.any([
      control.signal,
      runAbort.signal,
      ...(pauseSignal === undefined ? [] : [pauseSignal]),
    ])

    const readers = defaultReaders()
    const MAX_SUBFLOW_DEPTH = 4

    // A subflow runs inside the parent run's lease/runId, with its own flow
    // definition, agents and workspace. Child progress is not checkpointed:
    // pausing inside a subflow pauses the parent, and resume re-runs the
    // subflow node from its start (at-least-once).
    const persistParentMeta = async (): Promise<void> => {
      if (runMeta !== undefined) {
        runMeta.updatedAt = nowIso()
        await writeRunMetadata(metaPath, runMeta)
      }
    }
    const subflowConsumed = new Set<string>()
    const runChildFlow = async (
      node: FlowCallNode,
      nodeId: string,
      env: EvalEnv,
      invocation: { path: string; parallel: boolean },
    ): Promise<SubflowRunOutcome> => {
      const depth = control.subflowDepth ?? 0
      if (depth >= MAX_SUBFLOW_DEPTH) {
        return { ok: false, error: `subflow depth limit (${MAX_SUBFLOW_DEPTH}) exceeded at "${node.flow}"` }
      }
      const renderInput = (value: unknown): unknown => {
        if (typeof value === 'string') return renderTemplate(value, env, readers)
        if (Array.isArray(value)) return value.map(renderInput)
        if (value !== null && typeof value === 'object') {
          const out: Record<string, unknown> = {}
          for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = renderInput(item)
          return out
        }
        return value
      }
      try {
        const renderedInput = renderInput(node.input ?? {}) as Record<string, unknown>
        const childInput = node.inheritState === true ? { ...env.state, ...renderedInput } : renderedInput
        const flowDir = await resolveSubflowDir(node.flow, loaded.dir, workspaceRoot)
        const child = await loadFlow({ flow: flowDir, baseDir: workspaceRoot, input: childInput })
        const parentMeta = runMeta
        if (parentMeta === undefined) return { ok: false, error: 'subflow: run metadata unavailable' }
        const invocationKey = `${nodeId}|${invocation.path}`
        const subflows = parentMeta.subflows ?? (parentMeta.subflows = {})
        let entry = subflows[invocationKey]
        if (entry === undefined) {
          entry = { flow: child.spec.name, history: [] }
          subflows[invocationKey] = entry
        }
        entry.flow = child.spec.name
        const prev = entry.current
        const prevMeta = prev === undefined
          ? undefined
          : await readRunMetadata(runMetaPath(workspaceRoot, child.spec.name, prev.runId))
        const prevStatus = prevMeta?.status ?? prev?.status
        const consumed = subflowConsumed.has(invocationKey)
        const terminalFailure = prevStatus === 'failed' || prevStatus === 'cancelled' || prevStatus === 'error'
        const fresh = invocation.parallel === true || consumed || prev === undefined
          || prevMeta === undefined || terminalFailure

        const executeChildRun = async (
          childRunId: string,
          generation: number,
          resumeChild: boolean,
        ): Promise<SubflowRunOutcome> => {
          let childLease
          try {
            childLease = await acquireLease({
              path: runLeasePath(workspaceRoot, child.spec.name, childRunId),
              runId: childRunId,
              owner: `subflow:${flowId}:${runId}`,
              takeover: parsed.takeover,
              ttlMs: resolved.leaseTtlMs,
              heartbeatMs: resolved.leaseHeartbeatMs,
            })
          } catch (error) {
            // A lease conflict is retryable. Keep an existing child mapping;
            // a brand-new generation that never started should not be left as
            // the current visit.
            if (!resumeChild && entry.current?.runId === childRunId) entry.current = undefined
            return { ok: false, error: `subflow lease: ${messageOf(error)}` }
          }
          try {
            const childParsed: ParsedArgs = {
              resumeStrict: parsed.resumeStrict,
              backgroundMode: 'foreground',
              autoResume: 0,
              takeover: parsed.takeover,
              inspect: false,
            }
            const childResult = await executeRun(ctx, resolved, child, workspaceRoot, childParsed, childRunId, {
              signal: control.signal,
              resume: resumeChild,
              parent: control.parent,
              monitor: null,
              onLog: control.onLog,
              onPhase: control.onPhase,
              parentRunId: runId,
              parentFlow: flowId,
              invocationKey,
              generation,
              internal: true,
              pauseSignal: runAbort.signal,
              sharedBudget: true,
              subflowDepth: depth + 1,
              projectLocks,
              approval: control.approval,
            })
            if (entry.current !== undefined) {
              entry.current.status = childResult.stopReason
              await persistParentMeta()
            }
            if (childResult.stopReason === 'completed') {
              const cp = parseCheckpoint(
                await readFile(join(workspaceRoot, child.spec.name, 'runs', childRunId, 'checkpoint.json'), 'utf8'),
              )
              subflowConsumed.add(invocationKey)
              return { ok: true, state: cp.state }
            }
            if (childResult.stopReason === 'paused') return { ok: false, paused: true }
            if (childResult.stopReason === 'cancelled') return { ok: false, cancelled: true }
            subflowConsumed.add(invocationKey)
            const message = childResult.error === undefined
              ? `subflow "${child.spec.name}" ${childResult.stopReason}`
              : `${child.spec.name} ${childResult.error.node}: ${childResult.error.message}`
            return { ok: false, error: message }
          } finally {
            await childLease.release()
          }
        }

        if (!fresh && prev !== undefined) {
          if (prevStatus === 'completed') {
            const cp = parseCheckpoint(
              await readFile(join(workspaceRoot, child.spec.name, 'runs', prev.runId, 'checkpoint.json'), 'utf8'),
            )
            subflowConsumed.add(invocationKey)
            return { ok: true, state: cp.state }
          }
          entry.current = { runId: prev.runId, generation: prev.generation, status: 'running' }
          await persistParentMeta()
          return await executeChildRun(prev.runId, prev.generation, true)
        }

        const history = entry.history ?? []
        if (prev !== undefined) {
          const reason = invocation.parallel
            ? 'parallel-restart'
            : terminalFailure ? 'retry' : consumed ? 'new-visit' : 'new-visit'
          history.push({
            runId: prev.runId,
            generation: prev.generation,
            ...(prevStatus !== undefined ? { status: prevStatus } : {}),
            reason,
          })
        }
        entry.history = history
        const maxGeneration = Math.max(
          0,
          ...history.map(item => item.generation),
          ...(prev !== undefined ? [prev.generation] : []),
        )
        const generation = maxGeneration + 1
        const shortHash = createHash('sha256').update(invocationKey).digest('hex').slice(0, 12)
        const childRunId = `${runId}-${shortHash}-g${generation}`
        entry.current = { runId: childRunId, generation, status: 'running' }
        await persistParentMeta()
        return await executeChildRun(childRunId, generation, false)
      } catch (error) {
        return { ok: false, error: messageOf(error) }
      }
    }
    const hooks: OrchestratorHooks = {
      async runAgent(node, taskText) {
        if (isRunPaused()) return { ok: false, error: 'run paused (timeout)' }
        seq++
        const childId = runner.sessionId(node.agent)
        monitor?.agentStart(seq, node.agent, undefined, childId)
        const cfg = loaded.agents[node.agent]
        const result = await runner.call({
          agentId: node.agent,
          config: cfg,
          taskText,
          structured: node.outputSchema ? { schema: node.outputSchema } : undefined,
          timeoutMs: clampTimeout(node.timeoutMs ?? loaded.spec.defaults?.timeoutMs, resolved.defaultTimeoutMs, resolved.maxTimeoutMs),
          signal: nodeSignal(),
        })
        if (result.usage !== undefined) {
          runUsage.inputTokens += result.usage.inputTokens
          runUsage.outputTokens += result.usage.outputTokens
          runUsage.cacheReadTokens += result.usage.cacheReadTokens
          runUsage.cacheWriteTokens += result.usage.cacheWriteTokens
          runUsage.totalTokens += result.usage.totalTokens
        }
        monitor?.agentEnd(seq, result.ok ? 'completed' : 'failed')
        if (tokenBudget !== undefined && runUsage.totalTokens > tokenBudget) {
          return {
            ok: false,
            error: `token budget exceeded: ${runUsage.totalTokens} > ${tokenBudget}`,
            fatal: true,
          }
        }
        return { ok: result.ok, store: node.store, value: result.value, error: result.error }
      },
      async runCode(node, env) {
        const api: CodeNodeApi = {
          state: env.state,
          item: env.item,
          loopIndex: env.loopIndex,
          get: path => getPath(env.state, path),
          render: template => renderTemplate(template, env, readers),
          now: () => Date.now(),
          log: (message) => {
            const line = `[workflow:${flowId}] code ${message}`
            control.onLog?.(line)
            console.log(line)
          },
          fail: (message: string): never => { throw new CodeFailError(message) },
          signal: nodeSignal(),
        }
        try {
          const result = await executeCodeNode(node, api, {
            baseDir: loaded.dir,
            timeoutMs: clampTimeout(node.timeoutMs, 5_000, resolved.defaultTimeoutMs),
          })
          return { ok: true, ...result }
        } catch (error) {
          if (error instanceof CodeFailError) return { ok: false, fatal: true, error: error.message }
          return { ok: false, error: messageOf(error) }
        }
      },
      async runCommand(node, nodeId, env) {
        const cwd = node.cwd === undefined
          ? loaded.dir
          : resolve(loaded.dir, renderTemplate(node.cwd, env, readers))
        const args = (node.args ?? []).map(arg => renderTemplate(arg, env, readers))
        const idempotencyKey = node.idempotencyKey === undefined
          ? `${flowId}:${runId}:${nodeId}`
          : renderTemplate(node.idempotencyKey, env, readers)
        const childEnv: Record<string, string | undefined> = { ...process.env }
        for (const [key, value] of Object.entries(node.env ?? {})) {
          childEnv[key] = renderTemplate(value, env, readers)
        }
        childEnv.DSH_WORKFLOW_FLOW_ID = flowId
        childEnv.DSH_WORKFLOW_RUN_ID = runId
        childEnv.DSH_WORKFLOW_NODE_ID = nodeId
        childEnv.DSH_WORKFLOW_IDEMPOTENCY_KEY = idempotencyKey
        childEnv.DSH_WORKFLOW_RUN_DIR = join(workspaceRoot, flowId, 'runs', runId)
        try {
          let argv: readonly string[] | undefined
          if (node.sandbox !== undefined) {
            const sandbox = ctx.get('sandbox') as SandboxLike | undefined
            if (sandbox === undefined) throw new Error('command sandbox requested but ctx.sandbox is unavailable')
            const executable = resolveCommandExecutable(node.run, cwd)
            const confined = await sandbox.confine(
              [executable, ...args],
              {
                mode: node.sandbox,
                workspaceRoot: sharedWorkspace ?? cwd,
                ...(control.parent?.sessionId === undefined ? {} : { sessionId: control.parent.sessionId }),
              },
              nodeSignal(),
            )
            if (confined.enforcement !== 'full') {
              const line = `[workflow:${flowId}] command sandbox enforcement=${confined.enforcement} for ${nodeId}`
              control.onLog?.(line)
              console.log(line)
            }
            argv = confined.argv
          }
          const result = await executeCommand(node, {
            cwd,
            args,
            ...(argv === undefined ? {} : { argv }),
            env: childEnv,
            parse: node.parse ?? 'json',
            timeoutMs: clampTimeout(node.timeoutMs, 5_000, resolved.defaultTimeoutMs),
            signal: nodeSignal(),
          })
          return { ok: true, ...result }
        } catch (error) {
          return { ok: false, error: messageOf(error) }
        }
      },
      async runSubflow(node, nodeId, env, invocation) {
        return await runChildFlow(node, nodeId, env, invocation)
      },
      emit: (event, payload) => {
        const line = `[workflow:${flowId}] ${event}${payload === undefined ? '' : ` ${JSON.stringify(payload)}`}`
        control.onLog?.(line)
        console.log(line)
      },
      checkpoint: saveCheckpoint,
      onPhase: (title) => {
        control.onPhase?.(title)
        console.log(`[workflow:${flowId}] phase ${title}`)
      },
      isCancelled: () => control.signal.aborted,
      isRunPaused,
      now: () => Date.now(),
      runTimeoutMs: () => control.sharedBudget === true ? 0 : (loaded.spec.defaults?.runTimeoutMs ?? resolved.runTimeoutMs),
      readers,
    }

    const result = await runOrchestrator(loaded.spec, loaded.agents, initialState, loaded.spec.entry, hooks, restore, { flowId, runId })
    clearRunTimer()

    // Session disposition: dispose every run session on every outcome, so
    // paused/cancelled runs also release live agents and export transcripts.
    // Resume rebuilds session-mode agents from the persisted session.
    await runner.disposeAll()

    if (result.stopReason === 'completed' && loaded.spec.returns !== undefined) {
      const contract = validateStateAgainstShape(result.state, loaded.spec.returns)
      if (!contract.ok) {
        monitor?.runEnd('error')
        throw new Error(`flow returns contract failed: ${contract.errors.join('; ')}`)
      }
    }
    monitor?.runEnd(result.stopReason)

    let snapshot: Awaited<ReturnType<typeof snapshotWorkspace>> | undefined
    if (sharedWorkspace !== undefined && result.stopReason === 'completed') {
      try {
        snapshot = await snapshotWorkspace(sharedWorkspace)
      } catch (error) {
        const line = `[workflow:${flowId}] artifact snapshot failed: ${messageOf(error)}`
        control.onLog?.(line)
        console.log(line)
      }
    }

    // Collect declared outputs to a stable location (option C).
    const outputDir = parsed.outputDir !== undefined
      ? (isAbsolute(parsed.outputDir) ? parsed.outputDir : join(workspaceRoot, parsed.outputDir))
      : join(workspaceRoot, flowId, 'output')
    const outputs = await collectOutputs(loaded.spec, result.state, flowId, runId, workspaceRoot, outputDir)
    const descendants = runMeta === undefined
      ? { children: [] as RunChildSummary[], transcripts: {} as Record<string, string> }
      : await collectDescendantRuns(workspaceRoot, runMeta)
    const transcriptMap: Record<string, string> = {}
    for (const entry of transcriptManifest) {
      transcriptMap[`attempt-${entry.attempt}/${entry.agent}${entry.invoke === 1 ? '' : `#${entry.invoke}`}`] = entry.file
    }
    Object.assign(transcriptMap, descendants.transcripts)

    const payload: RunWorkflowResult = {
      stopReason: result.stopReason as StopReason,
      runId,
      result: result.stopReason === 'completed' ? summarize(result.state) : undefined,
      ...(outputs.length > 0 ? { outputs } : {}),
      ...(Object.keys(transcriptMap).length > 0 ? { transcripts: transcriptMap } : {}),
      ...(descendants.children.length > 0 ? { children: descendants.children } : {}),
      ...(result.error ? { error: { node: result.error.node, message: result.error.message, checkpointPath } } : {}),
    }
    if (result.stopReason === 'paused') {
      payload.checkpointPath = checkpointPath
      payload.message = `run paused by the run budget; resume it with run_workflow({ flow: "${flowId}", resumeRunId: "${runId}" })`
    }
    if (result.stopReason === 'cancelled') {
      payload.checkpointPath = checkpointPath
      payload.message = `run cancelled; checkpoint retained at ${checkpointPath}`
    }
    if (runMeta !== undefined) {
      const stopReason = result.stopReason as StopReason
      const finishedAt = stopReason === 'paused' ? undefined : nowIso()
      runMeta = {
        ...runMeta,
        status: stopReason,
        stopReason,
        attempt,
        updatedAt: nowIso(),
        ...(finishedAt !== undefined ? { finishedAt } : {}),
        transcriptManifest,
        ...(outputs.length > 0 ? { outputs } : {}),
        capabilities: buildCapabilityManifest(loaded.spec, loaded.agents, loaded.subflows),
        ...(control.approval === undefined ? {} : { approval: control.approval }),
        ...(snapshot === undefined ? {} : {
          artifacts: snapshot.artifacts,
          ...(snapshot.truncated ? { artifactsTruncated: true } : {}),
        }),
        usage: runUsage,
        ...(result.error ? { error: { node: result.error.node, message: result.error.message, checkpointPath } } : {}),
      }
      await writeRunMetadata(metaPath, runMeta)
      if (stopReason !== 'paused') {
        const summary: RunSummary = {
          flowId,
          runId,
          stopReason,
          finishedAt: finishedAt ?? nowIso(),
          ...(runMeta.parentRunId !== undefined ? { parentRunId: runMeta.parentRunId } : {}),
          ...summarizeResult(stopReason === 'completed' ? payload.result : undefined),
          ...(outputs.length > 0 ? { outputs } : {}),
          capabilities: buildCapabilityManifest(loaded.spec, loaded.agents, loaded.subflows),
          ...(control.approval === undefined ? {} : { approval: control.approval }),
          ...(snapshot === undefined ? {} : {
            artifacts: snapshot.artifacts,
            ...(snapshot.truncated ? { artifactsTruncated: true } : {}),
          }),
          usage: runUsage,
          ...(descendants.children.length > 0
            ? {
                children: descendants.children.map(child => ({
                  parentFlow: child.parentFlow,
                  parentRunId: child.parentRunId,
                  flow: child.flow,
                  runId: child.runId,
                  stopReason: child.stopReason,
                  ...(child.outputs !== undefined ? { outputs: child.outputs } : {}),
                  ...(child.error !== undefined ? { error: child.error } : {}),
                })),
              }
            : {}),
          ...(result.error ? { error: { node: result.error.node, message: result.error.message, checkpointPath } } : {}),
        }
        await writeRunSummary(summaryFile, summary)
      }
    }
    return payload
  } catch (error) {
    const message = messageOf(error)
    if (runMeta !== undefined) {
      const finishedAt = nowIso()
      runMeta = {
        ...runMeta,
        status: 'error',
        stopReason: 'error',
        updatedAt: finishedAt,
        finishedAt,
        usage: runUsage,
        error: { node: 'run_workflow', message, checkpointPath },
      }
      try {
        await writeRunMetadata(metaPath, runMeta)
        await writeRunSummary(summaryFile, {
          flowId,
          runId,
          stopReason: 'error',
          finishedAt,
          usage: runUsage,
          ...(runMeta.capabilities === undefined ? {} : { capabilities: runMeta.capabilities }),
          ...(runMeta.approval === undefined ? {} : { approval: runMeta.approval }),
          ...(runMeta.parentRunId !== undefined ? { parentRunId: runMeta.parentRunId } : {}),
          error: { node: 'run_workflow', message, checkpointPath },
        })
      } catch { /* metadata failures must not replace the original error */ }
    }
    return {
      stopReason: 'error',
      runId,
      error: { node: 'run_workflow', message, checkpointPath },
    }
  } finally {
    clearRunTimer()
    if (ownsProjectLocks) {
      for (const project of [...projectLocks.leases.keys()]) {
        try { await refreshProjectMarker(workspaceRoot, project, flowId, runId) } catch { /* best effort */ }
        const lease = projectLocks.leases.get(project)
        if (lease !== undefined) {
          try { await lease.release() } catch { /* best effort */ }
        }
      }
      projectLocks.leases.clear()
      projectLocks.pending.clear()
    } else {
      for (const project of acquiredProjects) {
        try { await refreshProjectMarker(workspaceRoot, project, flowId, runId) } catch { /* best effort */ }
      }
    }
  }
}

function stopReasonFromStatus(status: RunStatus | undefined): StopReason {
  return status === undefined || status === 'running' ? 'paused' : status
}

async function collectDescendantRuns(
  workspaceRoot: string,
  parentMeta: RunMetadata,
  prefix = '',
): Promise<{ children: RunChildSummary[]; transcripts: Record<string, string> }> {
  const children: RunChildSummary[] = []
  const transcripts: Record<string, string> = {}
  for (const visit of Object.values(parentMeta.subflows ?? {})) {
    const current = visit.current
    if (current === undefined) continue
    const childMeta = await readRunMetadata(runMetaPath(workspaceRoot, visit.flow, current.runId))
    const directTranscripts: Record<string, string> = {}
    if (childMeta !== undefined) {
      for (const entry of childMeta.transcriptManifest ?? []) {
        const rel = `attempt-${entry.attempt}/${entry.agent}${entry.invoke === 1 ? '' : `#${entry.invoke}`}`
        directTranscripts[rel] = entry.file
        transcripts[`${prefix}${visit.flow}@${current.runId}/${rel}`] = entry.file
      }
    }
    children.push({
      parentFlow: parentMeta.flowId,
      parentRunId: parentMeta.runId,
      flow: visit.flow,
      runId: current.runId,
      stopReason: childMeta !== undefined ? stopReasonFromStatus(childMeta.stopReason ?? childMeta.status) : stopReasonFromStatus(current.status),
      ...(childMeta?.outputs !== undefined ? { outputs: childMeta.outputs } : {}),
      ...(Object.keys(directTranscripts).length > 0 ? { transcripts: directTranscripts } : {}),
      ...(childMeta?.error !== undefined ? { error: childMeta.error } : {}),
    })
    if (childMeta !== undefined) {
      const nested = await collectDescendantRuns(workspaceRoot, childMeta, `${prefix}${visit.flow}@${current.runId}/`)
      children.push(...nested.children)
      Object.assign(transcripts, nested.transcripts)
    }
  }
  return { children, transcripts }
}

function summarize(state: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(state)) {
    if (k === 'history' || k === 'results' || k === 'counts') out[k] = Array.isArray(v) ? `${v.length} items` : v
    else out[k] = v
  }
  return out
}

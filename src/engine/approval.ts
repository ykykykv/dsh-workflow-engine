/**
 * Task-level approval: one interactive decision per workflow task, with an
 * in-process grant cache so a paused task can resume without re-asking the
 * same host/session. The cache is intentionally memory-only; a host restart
 * asks again.
 * @module @deepseek-ai/dsh-workflow-engine/approval
 */
import type { CapabilityManifest, TaskApprovalInfo } from '../types.ts'
import { capabilityManifestHash, capabilitySummary, resolveTaskApproval } from './capabilities.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface ApprovalServiceLike {
  request(request: {
    agent: Agent
    toolName: string
    callId?: unknown
    reason?: string
    signal?: AbortSignal
  }): Promise<ApprovalOutcome>
}

interface CachedGrant {
  manifestHash: string
  approvedAt: string
}

export class TaskApprovalCache {
  private readonly grants = new Map<string, CachedGrant>()

  private key(sessionId: string, runId: string): string {
    return `${sessionId}\u0000${runId}`
  }

  get(sessionId: string, runId: string, manifestHash: string): CachedGrant | undefined {
    const grant = this.grants.get(this.key(sessionId, runId))
    return grant?.manifestHash === manifestHash ? grant : undefined
  }

  set(sessionId: string, runId: string, manifestHash: string): string {
    const approvedAt = new Date().toISOString()
    this.grants.set(this.key(sessionId, runId), { manifestHash, approvedAt })
    return approvedAt
  }

  clear(sessionId: string, runId: string): void {
    this.grants.delete(this.key(sessionId, runId))
  }
}

export interface EnsureTaskApprovalOptions {
  manifest: CapabilityManifest
  runId: string
  agent?: Agent
  approval?: ApprovalServiceLike
  signal: AbortSignal
  callId?: unknown
  cache: TaskApprovalCache
}

export async function ensureTaskApproval(options: EnsureTaskApprovalOptions): Promise<TaskApprovalInfo> {
  const manifestHash = capabilityManifestHash(options.manifest)
  const policy = options.manifest.approval
  const mode = resolveTaskApproval(options.manifest)
  const base = { mode, policy, manifestHash }
  if (mode === 'none') {
    return { ...base, required: false, allowed: true, source: 'not-required' }
  }
  if (options.agent === undefined) {
    return { ...base, required: false, allowed: true, source: 'unattended' }
  }
  if (options.approval === undefined) {
    throw new Error(
      'task approval requires an available approval service; '
      + 'enable the DSH user-approval service or set capabilities.approval="none" for a trusted flow',
    )
  }
  const sessionId = options.agent.session.id
  const cached = options.cache.get(sessionId, options.runId, manifestHash)
  if (cached !== undefined) {
    return {
      ...base,
      required: true,
      allowed: true,
      source: 'cache',
      approvedAt: cached.approvedAt,
    }
  }
  const outcome = await options.approval.request({
    agent: options.agent,
    toolName: 'run_workflow',
    ...(options.callId === undefined ? {} : { callId: options.callId }),
    reason: `Task approval for workflow "${options.manifest.flow}" (run ${options.runId}). `
      + `${capabilitySummary(options.manifest)}. `
      + 'Approval covers this task and its in-host resumes; restarting the host asks again.',
    signal: options.signal,
  })
  if (outcome !== 'allowed-once') {
    throw new Error(`task approval ${outcome}: workflow "${options.manifest.flow}" was not started`)
  }
  const approvedAt = options.cache.set(sessionId, options.runId, manifestHash)
  return {
    ...base,
    required: true,
    allowed: true,
    source: 'user',
    approvedAt,
  }
}

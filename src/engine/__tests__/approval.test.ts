import { describe, expect, it } from 'vitest'
import { ensureTaskApproval, TaskApprovalCache, type ApprovalServiceLike } from '../approval.ts'
import type { CapabilityManifest } from '../../types.ts'

const baseManifest: CapabilityManifest = {
  version: 1,
  flow: 'demo',
  approval: 'task',
  agents: [],
  models: [],
  commands: { host: [], sandboxed: [] },
  codeNodes: 0,
  tools: { unrestricted: false, names: [], plugins: 0, skills: 0 },
  network: { modelApi: false, web: false },
  writes: { sharedWorkspaces: [], outputs: [], agentRoots: [] },
  limits: {},
}

const agent = { session: { id: 'session-1' } } as never

function service(outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'): {
  api: ApprovalServiceLike
  calls: number[]
} {
  const calls: number[] = []
  return {
    calls,
    api: {
      async request() {
        calls.push(1)
        return outcome
      },
    },
  }
}

describe('task-level approval', () => {
  it('does not ask for a trusted flow', async () => {
    const cache = new TaskApprovalCache()
    const result = await ensureTaskApproval({
      manifest: { ...baseManifest, approval: 'none' },
      runId: 'r1',
      signal: new AbortController().signal,
      cache,
    })
    expect(result.allowed).toBe(true)
    expect(result.source).toBe('not-required')
    expect(result.mode).toBe('none')
    expect(result.policy).toBe('none')
  })

  it('allows an unattended host call without an interactive agent', async () => {
    const cache = new TaskApprovalCache()
    const result = await ensureTaskApproval({
      manifest: baseManifest,
      runId: 'r1',
      signal: new AbortController().signal,
      cache,
    })
    expect(result.allowed).toBe(true)
    expect(result.source).toBe('unattended')
    expect(result.mode).toBe('task')
  })

  it('auto-skips approval for an agent-only flow', async () => {
    const cache = new TaskApprovalCache()
    const stub = service('rejected')
    const result = await ensureTaskApproval({
      manifest: { ...baseManifest, approval: 'auto' },
      runId: 'r1',
      agent,
      approval: stub.api,
      signal: new AbortController().signal,
      cache,
    })
    expect(result.allowed).toBe(true)
    expect(result.source).toBe('not-required')
    expect(result.mode).toBe('none')
    expect(result.policy).toBe('auto')
    expect(stub.calls).toHaveLength(0)
  })

  it('auto-asks for an interactive flow with a host command', async () => {
    const cache = new TaskApprovalCache()
    const stub = service('allowed-once')
    const result = await ensureTaskApproval({
      manifest: {
        ...baseManifest,
        approval: 'auto',
        commands: { host: ['pwsh'], sandboxed: [] },
      },
      runId: 'r1',
      agent,
      approval: stub.api,
      signal: new AbortController().signal,
      cache,
    })
    expect(result.allowed).toBe(true)
    expect(result.source).toBe('user')
    expect(result.mode).toBe('task')
    expect(result.policy).toBe('auto')
    expect(stub.calls).toHaveLength(1)
  })

  it('asks once and reuses the grant for a paused task resume', async () => {
    const cache = new TaskApprovalCache()
    const stub = service('allowed-once')
    const first = await ensureTaskApproval({
      manifest: baseManifest,
      runId: 'r1',
      agent,
      approval: stub.api,
      signal: new AbortController().signal,
      cache,
    })
    expect(first.source).toBe('user')
    expect(stub.calls).toHaveLength(1)
    const resumed = await ensureTaskApproval({
      manifest: baseManifest,
      runId: 'r1',
      agent,
      approval: stub.api,
      signal: new AbortController().signal,
      cache,
    })
    expect(resumed.source).toBe('cache')
    expect(stub.calls).toHaveLength(1)
  })

  it('asks again when the manifest changes and fails closed on rejection', async () => {
    const cache = new TaskApprovalCache()
    const allowed = service('allowed-once')
    await ensureTaskApproval({
      manifest: baseManifest, runId: 'r1', agent,
      approval: allowed.api, signal: new AbortController().signal, cache,
    })
    await expect(ensureTaskApproval({
      manifest: { ...baseManifest, codeNodes: 1 },
      runId: 'r1',
      agent,
      approval: service('rejected').api,
      signal: new AbortController().signal,
      cache,
    })).rejects.toThrow(/task approval rejected/)
    expect(allowed.calls).toHaveLength(1)
  })

  it('fails closed when an interactive task needs approval but no service exists', async () => {
    await expect(ensureTaskApproval({
      manifest: baseManifest,
      runId: 'r1',
      agent,
      signal: new AbortController().signal,
      cache: new TaskApprovalCache(),
    })).rejects.toThrow(/approval service/)
  })
})

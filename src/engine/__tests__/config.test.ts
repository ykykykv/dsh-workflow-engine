import { describe, expect, it } from 'vitest'
import { resolveEngineConfig } from '../config.ts'

describe('resolveEngineConfig', () => {
  it('uses defaults and applies config values', () => {
    const defaults = resolveEngineConfig({}, {})
    expect(defaults).toEqual({
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 600_000,
      runTimeoutMs: 0,
      maxResultChars: 20_000,
      defaultExample: 'guess-number',
      leaseTtlMs: 30_000,
      leaseHeartbeatMs: 5_000,
      autoBackgroundThresholdMs: 300_000,
    })

    const configured = resolveEngineConfig({ leaseTtlMs: 12_000, leaseHeartbeatMs: 2_000 }, {})
    expect(configured.leaseTtlMs).toBe(12_000)
    expect(configured.leaseHeartbeatMs).toBe(2_000)
  })

  it('lets lease environment variables override plugin config and defaults', () => {
    const resolved = resolveEngineConfig(
      { leaseTtlMs: 12_000, leaseHeartbeatMs: 2_000 },
      { DSH_WORKFLOW_LEASE_TTL_MS: '9000', DSH_WORKFLOW_LEASE_HEARTBEAT_MS: '1000' },
    )
    expect(resolved.leaseTtlMs).toBe(9_000)
    expect(resolved.leaseHeartbeatMs).toBe(1_000)
  })

  it('rejects a heartbeat that is not smaller than the TTL', () => {
    expect(() => resolveEngineConfig({ leaseTtlMs: 5_000, leaseHeartbeatMs: 5_000 }, {})).toThrow(/leaseHeartbeatMs/)
    expect(() => resolveEngineConfig({ leaseTtlMs: 5_000, leaseHeartbeatMs: 6_000 }, {})).toThrow(/leaseHeartbeatMs/)
    expect(() => resolveEngineConfig(
      { leaseTtlMs: 10_000, leaseHeartbeatMs: 2_000 },
      { DSH_WORKFLOW_LEASE_HEARTBEAT_MS: '10000' },
    )).toThrow(/leaseHeartbeatMs/)
  })

  it('accepts a zero auto-background threshold and rejects negative values', () => {
    expect(resolveEngineConfig({ autoBackgroundThresholdMs: 0 }, {}).autoBackgroundThresholdMs).toBe(0)
    expect(() => resolveEngineConfig({ autoBackgroundThresholdMs: -1 }, {})).toThrow(/autoBackgroundThresholdMs/)
  })
})

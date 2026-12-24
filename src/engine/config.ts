import type { EngineConfig } from '../types.ts'

/** Fully resolved plugin configuration. */
export interface ResolvedConfig {
  defaultTimeoutMs: number
  maxTimeoutMs: number
  runTimeoutMs: number
  maxResultChars: number
  defaultExample: string
  leaseTtlMs: number
  leaseHeartbeatMs: number
  autoBackgroundThresholdMs: number
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

/**
 * Resolve plugin config with environment overrides for the lease values.
 * Priority for leases: environment > plugin config > defaults.
 */
export function resolveEngineConfig(
  config: EngineConfig = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedConfig {
  const leaseTtlMs = positiveNumber(env.DSH_WORKFLOW_LEASE_TTL_MS)
    ?? positiveNumber(config.leaseTtlMs) ?? 30_000
  const leaseHeartbeatMs = positiveNumber(env.DSH_WORKFLOW_LEASE_HEARTBEAT_MS)
    ?? positiveNumber(config.leaseHeartbeatMs) ?? 5_000
  if (!(leaseHeartbeatMs < leaseTtlMs)) {
    throw new Error('workflow-engine: leaseHeartbeatMs must be smaller than leaseTtlMs')
  }
  if (config.autoBackgroundThresholdMs !== undefined
    && (typeof config.autoBackgroundThresholdMs !== 'number'
      || !Number.isFinite(config.autoBackgroundThresholdMs)
      || config.autoBackgroundThresholdMs < 0)) {
    throw new Error('workflow-engine: autoBackgroundThresholdMs must be a non-negative number')
  }
  return {
    defaultTimeoutMs: config.defaultTimeoutMs ?? 120_000,
    maxTimeoutMs: config.maxTimeoutMs ?? 600_000,
    runTimeoutMs: config.runTimeoutMs ?? 0,
    maxResultChars: config.maxResultChars ?? 20_000,
    defaultExample: config.defaultExample ?? 'guess-number',
    leaseTtlMs,
    leaseHeartbeatMs,
    autoBackgroundThresholdMs: config.autoBackgroundThresholdMs ?? 300_000,
  }
}

/**
 * Token-usage extraction from session events. DSH commits a successful model
 * attempt as `assistant/message` and a failed/aborted attempt as
 * `assistant/attempt`; the latter has no surface message, so its usage exists
 * only in the recorded stream chunks.
 * @module @deepseek-ai/dsh-workflow-engine/usage
 */
import type { AgentUsage } from '../types.ts'

export interface UsageEvent {
  type?: string
  data?: {
    usage?: Partial<Record<keyof AgentUsage, number>>
    stream?: readonly unknown[]
  }
}

export function zeroUsage(): AgentUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }
}

export function addUsage(target: AgentUsage, delta: AgentUsage): void {
  target.inputTokens += delta.inputTokens
  target.outputTokens += delta.outputTokens
  target.cacheReadTokens += delta.cacheReadTokens
  target.cacheWriteTokens += delta.cacheWriteTokens
  target.totalTokens += delta.totalTokens
}

export function subtractUsage(after: AgentUsage, before: AgentUsage): AgentUsage {
  return {
    inputTokens: Math.max(0, after.inputTokens - before.inputTokens),
    outputTokens: Math.max(0, after.outputTokens - before.outputTokens),
    cacheReadTokens: Math.max(0, after.cacheReadTokens - before.cacheReadTokens),
    cacheWriteTokens: Math.max(0, after.cacheWriteTokens - before.cacheWriteTokens),
    totalTokens: Math.max(0, after.totalTokens - before.totalTokens),
  }
}

function normalizeUsage(raw: Partial<Record<keyof AgentUsage, number>> | undefined): AgentUsage {
  const inputTokens = typeof raw?.inputTokens === 'number' ? raw.inputTokens : 0
  const outputTokens = typeof raw?.outputTokens === 'number' ? raw.outputTokens : 0
  const cacheReadTokens = typeof raw?.cacheReadTokens === 'number' ? raw.cacheReadTokens : 0
  const cacheWriteTokens = typeof raw?.cacheWriteTokens === 'number' ? raw.cacheWriteTokens : 0
  const derived = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  const reported = typeof raw?.totalTokens === 'number' && raw.totalTokens > 0 ? raw.totalTokens : 0
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: Math.max(derived, reported),
  }
}

function usageFromStream(stream: readonly unknown[] | undefined): AgentUsage {
  const usage = zeroUsage()
  if (!Array.isArray(stream)) return usage
  for (const raw of stream) {
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as { chunk?: unknown; type?: unknown; usage?: unknown }
    const chunk = entry.chunk !== null && typeof entry.chunk === 'object'
      ? entry.chunk as { type?: unknown; usage?: unknown }
      : entry
    if (chunk.type !== 'usage') continue
    addUsage(usage, normalizeUsage(chunk.usage as Partial<Record<keyof AgentUsage, number>> | undefined))
  }
  return usage
}

/** Sum usage across assistant surface messages and failed attempts. */
export function usageFromEvents(events: readonly UsageEvent[]): AgentUsage {
  const total = zeroUsage()
  for (const event of events) {
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    const direct = event.data?.usage
    addUsage(total, direct !== undefined ? normalizeUsage(direct) : usageFromStream(event.data?.stream))
  }
  return total
}

export function sessionUsage(session: unknown): AgentUsage {
  try {
    const source = session as {
      snapshotEvents?: () => readonly UsageEvent[]
      ownEvents?: () => readonly UsageEvent[]
      events?: readonly UsageEvent[]
    }
    const events = typeof source.snapshotEvents === 'function'
      ? source.snapshotEvents()
      : typeof source.ownEvents === 'function' ? source.ownEvents() : source.events ?? []
    return usageFromEvents(events)
  } catch {
    return zeroUsage()
  }
}

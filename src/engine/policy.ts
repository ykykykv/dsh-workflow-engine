/**
 * Per-agent session policy: where the member session is visible and whether a
 * transcript copy is kept. Pure, so the precedence (agent → flow → plugin
 * default) is unit-testable without the dsh runtime.
 *
 * Plugin defaults: sessions are hidden from the Web sidebar (`origin:
 * 'subagent'`) and every agent's transcript is copied into the run directory.
 * A flow may override both in `defaults`, and an agent may override the flow.
 * @module @deepseek-ai/dsh-workflow-engine/policy
 */

export type SessionVisibility = 'listed' | 'hidden'
export type TranscriptMode = 'none' | 'run'

export interface AgentPolicyInput {
  visibility?: SessionVisibility
  transcript?: TranscriptMode
}

export interface AgentPolicyDefaults {
  /** Flow-level `defaults.visibility`; the plugin default is `hidden`. */
  defaultVisibility?: SessionVisibility
  /** Flow-level `defaults.transcript`; the plugin default is `run`. */
  defaultTranscript?: TranscriptMode
}

export interface AgentPolicy {
  /** True when the session must be created with `origin: 'subagent'`. */
  hidden: boolean
  /** Whether to write `runs/<runId>/agents/<agentId>.jsonl` before disposal. */
  transcript: TranscriptMode
}

/** Resolve the effective policy: agent field > flow default > plugin default. */
export function resolveAgentPolicy(config: AgentPolicyInput, defaults: AgentPolicyDefaults = {}): AgentPolicy {
  return {
    hidden: (config.visibility ?? defaults.defaultVisibility ?? 'hidden') === 'hidden',
    transcript: config.transcript ?? defaults.defaultTranscript ?? 'run',
  }
}

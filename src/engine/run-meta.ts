/**
 * Per-run lifecycle metadata (`run.json`) and the small terminal result
 * summary (`summaries/<runId>.json`). These are deliberately separate:
 * run.json stays inside the run directory and is needed for resume/scheduling,
 * while the summary lives outside so it survives checkpoint/run cleanup.
 * @module @deepseek-ai/dsh-workflow-engine/run-meta
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentUsage, CapabilityManifest, StopReason, TaskApprovalInfo } from '../types.ts'
import { atomicWriteFile } from './checkpoint.ts'

export type RunStatus = 'running' | StopReason

export interface TranscriptEntry {
  attempt: number
  agent: string
  invoke: number
  file: string
}

export interface RunOutput {
  from: string
  to: string
}

export interface SubflowVisitMeta {
  flow: string
  current?: { runId: string; generation: number; status?: RunStatus }
  history?: Array<{ runId: string; generation: number; status?: RunStatus; reason?: string }>
}

export interface RunArtifact {
  path: string
  sha256: string
  bytes: number
  modifiedAt: string
}

export interface RunMetadata {
  flowId: string
  runId: string
  status: RunStatus
  stopReason?: StopReason
  attempt: number
  startedAt: string
  updatedAt: string
  finishedAt?: string
  parentRunId?: string
  parentFlow?: string
  invocationKey?: string
  generation?: number
  internal?: boolean
  transcriptManifest?: TranscriptEntry[]
  outputs?: RunOutput[]
  artifacts?: RunArtifact[]
  artifactsTruncated?: boolean
  usage?: AgentUsage
  capabilities?: CapabilityManifest
  approval?: TaskApprovalInfo
  error?: { node: string; message: string; checkpointPath?: string }
  checkpointPath?: string
  subflows?: Record<string, SubflowVisitMeta>
}

export interface RunSummary {
  flowId: string
  runId: string
  stopReason: StopReason
  finishedAt: string
  parentRunId?: string
  result?: unknown
  resultTruncated?: boolean
  resultKeys?: string[]
  resultDigest?: string
  outputs?: RunOutput[]
  artifacts?: RunArtifact[]
  artifactsTruncated?: boolean
  usage?: AgentUsage
  capabilities?: CapabilityManifest
  approval?: TaskApprovalInfo
  error?: { node: string; message: string; checkpointPath?: string }
  children?: Array<{
    parentFlow?: string
    parentRunId?: string
    flow: string
    runId: string
    stopReason: StopReason
    outputs?: RunOutput[]
    error?: { node: string; message: string; checkpointPath?: string }
  }>
}

export function runDirPath(workspaceRoot: string, flowId: string, runId: string): string {
  return join(workspaceRoot, flowId, 'runs', runId)
}

export function runMetaPath(workspaceRoot: string, flowId: string, runId: string): string {
  return join(runDirPath(workspaceRoot, flowId, runId), 'run.json')
}

export function summaryPath(workspaceRoot: string, flowId: string, runId: string): string {
  return join(workspaceRoot, flowId, 'summaries', `${runId}.json`)
}

export async function readRunMetadata(path: string): Promise<RunMetadata | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as RunMetadata
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function writeRunMetadata(path: string, meta: RunMetadata): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, JSON.stringify(meta))
}

export async function writeRunSummary(path: string, summary: RunSummary): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, JSON.stringify(summary))
}

/** Cap the result stored in the small summary; the full result stays in the checkpoint/ledger. */
export function summarizeResult(result: unknown, maxBytes = 64 * 1024): Pick<RunSummary, 'result' | 'resultTruncated' | 'resultKeys' | 'resultDigest'> {
  if (result === undefined) return {}
  const text = JSON.stringify(result)
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { result }
  return {
    resultTruncated: true,
    resultKeys: result !== null && typeof result === 'object' ? Object.keys(result as Record<string, unknown>) : [],
    resultDigest: createHash('sha256').update(text).digest('hex'),
  }
}

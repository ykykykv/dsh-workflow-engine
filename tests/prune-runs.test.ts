import { afterEach, describe, expect, it } from 'vitest'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pruneRuns } from '../scripts/prune-runs-lib.mjs'

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 0, 1)
const tempDirs = []

async function tempWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), 'wfe-prune-'))
  tempDirs.push(dir)
  return dir
}

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value))
}

async function makeRun(workspace, flowId, runId, meta = {}, options = {}) {
  const runDir = join(workspace, flowId, 'runs', runId)
  await mkdir(join(runDir, 'workspace'), { recursive: true })
  await writeFile(join(runDir, 'workspace', 'artifact.txt'), 'artifact')
  if (options.legacy !== true) {
    await writeJson(join(runDir, 'run.json'), {
      flowId,
      runId,
      status: 'completed',
      startedAt: new Date(NOW - 41 * DAY_MS).toISOString(),
      updatedAt: new Date(NOW - 40 * DAY_MS).toISOString(),
      finishedAt: new Date(NOW - 40 * DAY_MS).toISOString(),
      ...meta,
    })
  }
  if (options.lease !== undefined) await writeJson(join(runDir, 'lease.json'), options.lease)
  return runDir
}

async function writeSummary(workspace, flowId, runId, finished) {
  const path = join(workspace, flowId, 'summaries', `${runId}.json`)
  await writeJson(path, { flowId, runId, stopReason: 'completed', finishedAt: new Date(finished).toISOString(), result: {} })
  return path
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('prune-runs', () => {
  it('deletes only expired terminal groups, protects paused/live/legacy runs, and cleans temporary artifacts', async () => {
    const workspace = await tempWorkspace()
    const old = new Date(NOW - 40 * DAY_MS).toISOString()
    const oldParent = await makeRun(workspace, 'flow-a', 'old', { finishedAt: old }, {
      lease: { expiresAt: NOW - 60_000 },
    })
    const oldChild = await makeRun(workspace, 'flow-b', 'old-child', {
      finishedAt: old,
      parentFlow: 'flow-a',
      parentRunId: 'old',
    })
    const recent = await makeRun(workspace, 'flow-a', 'recent', {
      finishedAt: new Date(NOW).toISOString(),
    }, {
      lease: { expiresAt: NOW - 60_000 },
    })
    const paused = await makeRun(workspace, 'flow-a', 'paused', {
      status: 'paused',
      finishedAt: undefined,
      updatedAt: new Date(NOW - 40 * DAY_MS).toISOString(),
    })
    const live = await makeRun(workspace, 'flow-a', 'live', {
      finishedAt: old,
    }, {
      lease: { expiresAt: NOW + 60_000 },
    })
    const legacy = await makeRun(workspace, 'flow-a', 'legacy', {}, { legacy: true })
    const guardedParent = await makeRun(workspace, 'flow-a', 'guarded-parent', { finishedAt: old })
    const guardedChild = await makeRun(workspace, 'flow-b', 'guarded-child', {
      status: 'paused',
      finishedAt: undefined,
      parentFlow: 'flow-a',
      parentRunId: 'guarded-parent',
    })
    const oldSummary = await writeSummary(workspace, 'flow-a', 'old', NOW - 40 * DAY_MS)
    const oldChildSummary = await writeSummary(workspace, 'flow-b', 'old-child', NOW - 40 * DAY_MS)
    const recentSummary = await writeSummary(workspace, 'flow-a', 'recent', NOW)

    const result = await pruneRuns({
      workspace,
      keepDays: 30,
      keepRuns: 0,
      apply: true,
      now: NOW,
    })

    expect(await exists(oldParent)).toBe(false)
    expect(await exists(oldChild)).toBe(false)
    expect(await exists(oldSummary)).toBe(false)
    expect(await exists(oldChildSummary)).toBe(false)

    expect(await exists(recent)).toBe(true)
    expect(await exists(join(recent, 'workspace'))).toBe(false)
    expect(await exists(join(recent, 'lease.json'))).toBe(false)
    expect(await exists(recentSummary)).toBe(true)

    expect(await exists(paused)).toBe(true)
    expect(await exists(live)).toBe(true)
    expect(await exists(join(live, 'lease.json'))).toBe(true)
    expect(await exists(legacy)).toBe(true)
    expect(await exists(guardedParent)).toBe(true)
    expect(await exists(guardedChild)).toBe(true)

    expect(result.counts).toEqual({ deleteRun: 2, deleteSummary: 2, cleanWorkspace: 1, cleanLease: 1 })
    expect(result.protectedRuns.has('flow-a/paused')).toBe(true)
    expect(result.protectedRuns.has('flow-a/live')).toBe(true)
    expect(result.protectedRuns.has('flow-a/guarded-parent')).toBe(true)
    expect(result.skippedNoMeta).toContain('flow-a/legacy')
  })

  it('filters top-level groups by --flow while still deleting their child runs', async () => {
    const workspace = await tempWorkspace()
    const old = new Date(NOW - 40 * DAY_MS).toISOString()
    const parent = await makeRun(workspace, 'flow-a', 'parent', { finishedAt: old })
    const child = await makeRun(workspace, 'flow-b', 'child', {
      finishedAt: old,
      parentFlow: 'flow-a',
      parentRunId: 'parent',
    })
    const other = await makeRun(workspace, 'flow-b', 'other', { finishedAt: old })
    const parentSummary = await writeSummary(workspace, 'flow-a', 'parent', NOW - 40 * DAY_MS)
    const otherSummary = await writeSummary(workspace, 'flow-b', 'other', NOW - 40 * DAY_MS)

    const result = await pruneRuns({
      workspace,
      flow: 'flow-a',
      keepDays: 0,
      keepRuns: 0,
      apply: true,
      now: NOW,
    })

    expect(await exists(parent)).toBe(false)
    expect(await exists(child)).toBe(false)
    expect(await exists(parentSummary)).toBe(false)
    expect(await exists(other)).toBe(true)
    expect(await exists(otherSummary)).toBe(true)
    expect(result.counts.deleteRun).toBe(2)
  })
})

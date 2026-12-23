/**
 * Manual cleanup for workflow run artifacts (library entry used by the CLI and tests).
 *
 * Defaults to a dry run. Terminal top-level runs (completed/failed/cancelled/error)
 * are protected while they are among the newest --keep-runs of their flow or are
 * younger than --keep-days (union). Paused/running runs, live leases, and legacy
 * runs without run.json are never touched. Child runs follow their parent group.
 * Terminal workspaces and stale leases are temporary and are cleaned for retained
 * terminal groups; whole run directories are only removed after retention.
 * Summary files in <flow>/summaries are pruned independently with the same defaults.
 * Output files and DSH session records are never touched.
 */
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'error'])
const DAY_MS = 86_400_000

export const PRUNE_DEFAULTS = Object.freeze({
  keepDays: 30,
  keepRuns: 20,
  apply: false,
})

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

async function isDirectory(path) {
  try { return (await stat(path)).isDirectory() } catch { return false }
}

async function isFile(path) {
  try { return (await stat(path)).isFile() } catch { return false }
}

function timeOf(meta) {
  const text = meta?.finishedAt ?? meta?.updatedAt
  const parsed = typeof text === 'string' ? Date.parse(text) : Number.NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function label(meta) {
  return `${meta.flowId}/${meta.runId}`
}

async function readLease(runDir) {
  const lease = await readJson(join(runDir, 'lease.json'))
  if (lease === undefined) return undefined
  return lease
}

function leaseIsLive(lease, now) {
  if (lease === undefined) return false
  const expiresAt = Number(lease.expiresAt)
  return !Number.isFinite(expiresAt) || expiresAt > now
}

/**
 * Inspect and optionally prune one workspace.
 * @returns {Promise<{counts: {deleteRun:number, deleteSummary:number, cleanWorkspace:number, cleanLease:number}, actions: Array<{kind:string, meta?:object, path?:string}>, protectedRuns: Set<string>, skippedNoMeta: string[]}>}
 */
export async function pruneRuns(options = {}) {
  const opts = {
    workspace: options.workspace ?? process.cwd(),
    flow: options.flow,
    keepDays: options.keepDays ?? PRUNE_DEFAULTS.keepDays,
    keepRuns: options.keepRuns ?? PRUNE_DEFAULTS.keepRuns,
    apply: options.apply === true,
    now: options.now ?? Date.now(),
    log: options.log ?? (() => {}),
  }
  if (typeof opts.workspace !== 'string' || opts.workspace === '') throw new Error('workspace is required')
  if (!Number.isFinite(opts.keepDays) || opts.keepDays < 0 || !Number.isFinite(opts.keepRuns) || opts.keepRuns < 0) {
    throw new Error('keepDays and keepRuns must be non-negative numbers')
  }
  if (opts.flow !== undefined && (typeof opts.flow !== 'string' || opts.flow === '')) throw new Error('flow must be a non-empty string')
  if (!Number.isFinite(opts.now)) throw new Error('now must be a finite timestamp')
  const out = typeof opts.log === 'function' ? opts.log : () => {}
  const workspace = resolve(opts.workspace)
  const now = opts.now

  const flowDirs = []
  for (const entry of await readdir(workspace, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    flowDirs.push({ flowDir: entry.name, runsDir: join(workspace, entry.name, 'runs') })
  }

  const metas = []
  const skippedNoMeta = []
  for (const { flowDir, runsDir } of flowDirs) {
    if (!(await isDirectory(runsDir))) continue
    for (const entry of await readdir(runsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const runDir = join(runsDir, entry.name)
      const meta = await readJson(join(runDir, 'run.json'))
      if (meta === undefined) {
        skippedNoMeta.push(`${flowDir}/${entry.name}`)
        continue
      }
      metas.push({ ...meta, flowDir, runDir })
    }
  }

  const childrenByParent = new Map()
  for (const meta of metas) {
    if (meta.parentRunId === undefined) continue
    if (meta.parentFlow === undefined) continue
    const parentKey = `${meta.parentFlow}/${meta.parentRunId}`
    if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, [])
    childrenByParent.get(parentKey).push(meta)
  }

  const liveLeaseCache = new Map()
  async function liveLeaseFor(meta) {
    if (!liveLeaseCache.has(meta.runDir)) liveLeaseCache.set(meta.runDir, leaseIsLive(await readLease(meta.runDir), now))
    return liveLeaseCache.get(meta.runDir)
  }

  const actions = []
  const protectedRuns = new Set()
  const groups = []
  for (const meta of metas) {
    if (meta.parentRunId !== undefined) continue
    const group = []
    const visit = (item) => {
      if (group.includes(item)) return
      group.push(item)
      for (const child of childrenByParent.get(`${item.flowId}/${item.runId}`) ?? []) visit(child)
    }
    visit(meta)
    groups.push({ root: meta, items: group })
  }

  for (const group of groups) {
    const { root, items } = group
    if (root.flowDir !== undefined && opts.flow !== undefined && root.flowDir !== opts.flow) continue
    const allTerminal = items.every(item => TERMINAL.has(item.status))
    const anyLive = (await Promise.all(items.map(liveLeaseFor))).some(Boolean)
    if (!allTerminal || anyLive || timeOf(root) === undefined) {
      for (const item of items) protectedRuns.add(label(item))
      continue
    }
    // Children may be orphaned from the scan if a legacy parent disappeared;
    // only treat them as terminal when their own metadata proves it.
    group.terminalTime = Math.max(...items.map(item => timeOf(item) ?? 0))
  }

  const terminalGroups = groups.filter(group => group.terminalTime !== undefined)
  const byFlow = new Map()
  for (const group of terminalGroups) {
    const flow = group.root.flowId
    if (!byFlow.has(flow)) byFlow.set(flow, [])
    byFlow.get(flow).push(group)
  }
  const deleteGroups = new Set()
  for (const [, flowGroups] of byFlow) {
    flowGroups.sort((a, b) => b.terminalTime - a.terminalTime)
    for (let i = 0; i < flowGroups.length; i++) {
      const group = flowGroups[i]
      const ageMs = now - group.terminalTime
      if (i >= opts.keepRuns && ageMs > opts.keepDays * DAY_MS) deleteGroups.add(group)
    }
  }

  for (const group of groups) {
    if (group.terminalTime === undefined) continue
    const selected = deleteGroups.has(group)
    for (const meta of group.items) {
      if (selected) {
        actions.push({ kind: 'delete-run', meta })
        continue
      }
      if (await liveLeaseFor(meta)) {
        protectedRuns.add(label(meta))
        continue
      }
      const workspaceDir = join(meta.runDir, 'workspace')
      if (await isDirectory(workspaceDir)) actions.push({ kind: 'clean-workspace', meta })
      if (await isFile(join(meta.runDir, 'lease.json'))) actions.push({ kind: 'clean-lease', meta })
    }
  }

  // Summaries have their own retention and may outlive their run directory.
  for (const { flowDir } of flowDirs) {
    if (opts.flow !== undefined && flowDir !== opts.flow) continue
    const summaryDir = join(workspace, flowDir, 'summaries')
    if (!(await isDirectory(summaryDir))) continue
    const summaries = []
    for (const entry of await readdir(summaryDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const path = join(summaryDir, entry.name)
      const summary = await readJson(path)
      if (summary === undefined) continue
      const finished = timeOf({ finishedAt: summary.finishedAt })
      if (finished === undefined) continue
      summaries.push({ path, summary, finished })
    }
    summaries.sort((a, b) => b.finished - a.finished)
    for (let i = 0; i < summaries.length; i++) {
      const item = summaries[i]
      if (i >= opts.keepRuns && now - item.finished > opts.keepDays * DAY_MS) {
        actions.push({ kind: 'delete-summary', path: item.path })
      }
    }
  }

  const counts = { deleteRun: 0, deleteSummary: 0, cleanWorkspace: 0, cleanLease: 0 }
  for (const action of actions) {
    if (action.kind === 'delete-run') {
      counts.deleteRun++
      out(`${opts.apply ? 'DELETE' : 'WOULD DELETE'} run ${label(action.meta)}`)
      if (opts.apply) await rm(action.meta.runDir, { recursive: true, force: true })
    } else if (action.kind === 'delete-summary') {
      counts.deleteSummary++
      out(`${opts.apply ? 'DELETE' : 'WOULD DELETE'} summary ${action.path}`)
      if (opts.apply) await rm(action.path, { force: true })
    } else if (action.kind === 'clean-workspace') {
      counts.cleanWorkspace++
      out(`${opts.apply ? 'CLEAN' : 'WOULD CLEAN'} workspace ${label(action.meta)}`)
      if (opts.apply) await rm(join(action.meta.runDir, 'workspace'), { recursive: true, force: true })
    } else if (action.kind === 'clean-lease') {
      counts.cleanLease++
      out(`${opts.apply ? 'CLEAN' : 'WOULD CLEAN'} stale lease ${label(action.meta)}`)
      if (opts.apply) await rm(join(action.meta.runDir, 'lease.json'), { force: true })
    }
  }

  out(`\n${opts.apply ? 'applied' : 'dry-run'}: runs=${counts.deleteRun} summaries=${counts.deleteSummary} workspaces=${counts.cleanWorkspace} leases=${counts.cleanLease} skipped-legacy=${skippedNoMeta.length}`)
  if (protectedRuns.size > 0) out(`protected runs: ${[...protectedRuns].slice(0, 10).join(', ')}${protectedRuns.size > 10 ? ' …' : ''}`)

  return { counts, actions, protectedRuns, skippedNoMeta }
}

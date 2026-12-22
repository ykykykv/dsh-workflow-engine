#!/usr/bin/env node
/**
 * Manual cleanup for workflow run artifacts.
 *
 * Defaults to a dry run. Terminal top-level runs (completed/failed/cancelled/error)
 * are protected while they are among the newest --keep-runs of their flow or are
 * younger than --keep-days (union). Paused/running runs, live leases, and legacy
 * runs without run.json are never touched. Child runs follow their parent group.
 * Terminal workspaces and stale leases are temporary and are cleaned for retained
 * terminal groups; whole run directories are only removed after retention.
 * Summary files in <flow>/summaries are pruned independently with the same defaults.
 * Output files and DSH session records are never touched.
 *
 * Usage:
 *   node scripts/prune-runs.mjs --workspace D:\repo [--flow name]
 *       [--keep-days 30] [--keep-runs 20] [--apply]
 */
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const opts = {
  workspace: process.cwd(),
  flow: undefined,
  keepDays: 30,
  keepRuns: 20,
  apply: false,
  help: false,
}
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === '--apply') opts.apply = true
  else if (arg === '--help' || arg === '-h') opts.help = true
  else if (arg === '--workspace') opts.workspace = args[++i]
  else if (arg === '--flow') opts.flow = args[++i]
  else if (arg === '--keep-days') opts.keepDays = Number(args[++i])
  else if (arg === '--keep-runs') opts.keepRuns = Number(args[++i])
  else {
    console.error(`prune-runs: unknown argument ${arg}`)
    process.exit(2)
  }
}
if (opts.help) {
  console.log('usage: node scripts/prune-runs.mjs --workspace <dir> [--flow <name>] [--keep-days 30] [--keep-runs 20] [--apply]')
  process.exit(0)
}
if (typeof opts.workspace !== 'string' || opts.workspace === '') {
  console.error('prune-runs: --workspace is required')
  process.exit(2)
}
if (!Number.isFinite(opts.keepDays) || opts.keepDays < 0 || !Number.isFinite(opts.keepRuns) || opts.keepRuns < 0) {
  console.error('prune-runs: --keep-days and --keep-runs must be non-negative numbers')
  process.exit(2)
}
const workspace = resolve(opts.workspace)
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'error'])
const DAY_MS = 86_400_000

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

const now = Date.now()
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
    console.log(`${opts.apply ? 'DELETE' : 'WOULD DELETE'} run ${label(action.meta)}`)
    if (opts.apply) await rm(action.meta.runDir, { recursive: true, force: true })
  } else if (action.kind === 'delete-summary') {
    counts.deleteSummary++
    console.log(`${opts.apply ? 'DELETE' : 'WOULD DELETE'} summary ${action.path}`)
    if (opts.apply) await rm(action.path, { force: true })
  } else if (action.kind === 'clean-workspace') {
    counts.cleanWorkspace++
    console.log(`${opts.apply ? 'CLEAN' : 'WOULD CLEAN'} workspace ${label(action.meta)}`)
    if (opts.apply) await rm(join(action.meta.runDir, 'workspace'), { recursive: true, force: true })
  } else if (action.kind === 'clean-lease') {
    counts.cleanLease++
    console.log(`${opts.apply ? 'CLEAN' : 'WOULD CLEAN'} stale lease ${label(action.meta)}`)
    if (opts.apply) await rm(join(action.meta.runDir, 'lease.json'), { force: true })
  }
}

console.log(`\n${opts.apply ? 'applied' : 'dry-run'}: runs=${counts.deleteRun} summaries=${counts.deleteSummary} workspaces=${counts.cleanWorkspace} leases=${counts.cleanLease} skipped-legacy=${skippedNoMeta.length}`)
if (protectedRuns.size > 0) console.log(`protected runs: ${[...protectedRuns].slice(0, 10).join(', ')}${protectedRuns.size > 10 ? ' …' : ''}`)

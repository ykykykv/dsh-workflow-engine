/**
 * Manual cleanup for shared modeling project directories that carry an engine
 * marker (`.dsh-workflow-project.json`). Dry-run by default; never deletes
 * directories without the marker, never deletes a directory holding a project
 * lock, and never deletes run output directories.
 */
import { access, readdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const SKIP = new Set(['node_modules', '.git'])
const MARKER = '.dsh-workflow-project.json'
const LOCK = '.dsh-workflow-project.lock'
const DAY_MS = 86_400_000

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return undefined }
}

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

export async function pruneProjects(options = {}) {
  const opts = {
    root: options.root ?? process.cwd(),
    keepDays: options.keepDays ?? 30,
    flow: options.flow,
    apply: options.apply === true,
    now: options.now ?? Date.now(),
    log: options.log ?? (() => {}),
  }
  if (typeof opts.root !== 'string' || opts.root === '') throw new Error('root is required')
  if (!Number.isFinite(opts.keepDays) || opts.keepDays < 0) throw new Error('keepDays must be non-negative')
  if (!Number.isFinite(opts.now)) throw new Error('now must be a finite timestamp')
  const root = resolve(opts.root)
  const found = []

  async function visit(dir) {
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    if (entries.some(entry => entry.isFile() && entry.name === MARKER)) {
      const marker = await readJson(join(dir, MARKER))
      const timeText = marker?.updatedAt ?? marker?.createdAt
      const time = typeof timeText === 'string' ? Date.parse(timeText) : Number.NaN
      if (dir !== root && marker !== undefined && Number.isFinite(time)) {
        found.push({ dir, marker, time })
      }
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP.has(entry.name)) continue
      await visit(join(dir, entry.name))
    }
  }
  await visit(root)

  const actions = []
  for (const item of found) {
    if (opts.flow !== undefined && item.marker.flowId !== opts.flow) continue
    const ageMs = opts.now - item.time
    if (!(ageMs > opts.keepDays * DAY_MS)) continue
    if (await exists(join(item.dir, LOCK))) {
      const lockInfo = await readJson(join(item.dir, LOCK))
      if (lockInfo === undefined || typeof lockInfo.expiresAt !== 'number' || lockInfo.expiresAt > opts.now) {
        actions.push({ kind: 'protect-lock', ...item })
        continue
      }
    }
    const markerRuns = Array.isArray(item.marker.runs) ? item.marker.runs : []
    if (markerRuns.length === 0) markerRuns.push(item.marker)
    let activeRun = false
    for (const candidate of markerRuns) {
      if (candidate === null || typeof candidate !== 'object') continue
      const row = candidate
      if (typeof row.workspaceRoot !== 'string' || typeof row.flowId !== 'string' || typeof row.runId !== 'string') continue
      const runMeta = await readJson(join(row.workspaceRoot, row.flowId, 'runs', row.runId, 'run.json'))
      if (runMeta?.status === 'running' || runMeta?.status === 'paused') {
        activeRun = true
        break
      }
    }
    if (activeRun) {
      actions.push({ kind: 'protect-run', ...item })
      continue
    }
    actions.push({ kind: 'delete-project', ...item })
  }

  const counts = { deleteProject: 0, protectedLock: 0, protectedRun: 0 }
  for (const action of actions) {
    if (action.kind === 'protect-lock') {
      counts.protectedLock++
      opts.log(`KEEP locked project ${action.dir}`)
      continue
    }
    if (action.kind === 'protect-run') {
      counts.protectedRun++
      opts.log(`KEEP project with active run ${action.dir}`)
      continue
    }
    counts.deleteProject++
    opts.log(`${opts.apply ? 'DELETE' : 'WOULD DELETE'} project ${action.dir}`)
    if (opts.apply) await rm(action.dir, { recursive: true, force: true })
  }
  return { counts, actions }
}

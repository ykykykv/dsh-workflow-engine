import { afterEach, describe, expect, it } from 'vitest'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pruneProjects } from '../scripts/prune-projects-lib.mjs'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 0, 1)
const dirs: string[] = []

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}
async function project(root: string, name: string, meta: object, lock = false): Promise<string> {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.dsh-workflow-project.json'), JSON.stringify(meta))
  if (lock) await writeFile(join(dir, '.dsh-workflow-project.lock'), 'not-json')
  return dir
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('prune-projects', () => {
  it('deletes only expired marked projects and protects locked/unmarked directories', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wfe-projects-'))
    dirs.push(root)
    const old = await project(root, 'old', { flowId: 'f', runId: 'r', updatedAt: new Date(NOW - 40 * DAY).toISOString() })
    const recent = await project(root, 'recent', { flowId: 'f', runId: 'r', updatedAt: new Date(NOW).toISOString() })
    const locked = await project(root, 'locked', { flowId: 'f', runId: 'r', updatedAt: new Date(NOW - 40 * DAY).toISOString() }, true)
    const unmarked = join(root, 'unmarked')
    await mkdir(unmarked)
    await writeFile(join(unmarked, 'keep.txt'), 'keep')

    const result = await pruneProjects({ root, keepDays: 30, apply: true, now: NOW })
    expect(await exists(old)).toBe(false)
    expect(await exists(recent)).toBe(true)
    expect(await exists(locked)).toBe(true)
    expect(await exists(unmarked)).toBe(true)
    expect(result.counts).toEqual({ deleteProject: 1, protectedLock: 1, protectedRun: 0 })
  })

  it('never deletes the passed root even when it carries a marker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wfe-project-root-'))
    dirs.push(root)
    await writeFile(join(root, '.dsh-workflow-project.json'), JSON.stringify({
      flowId: 'f', runId: 'r', updatedAt: new Date(NOW - 40 * DAY).toISOString(),
    }))
    const result = await pruneProjects({ root, keepDays: 30, apply: true, now: NOW })
    expect(await exists(root)).toBe(true)
    expect(result.counts.deleteProject).toBe(0)
  })

  it('ignores an expired project lock but protects a live one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wfe-project-locks-'))
    dirs.push(root)
    const meta = { flowId: 'f', runId: 'r', updatedAt: new Date(NOW - 40 * DAY).toISOString() }
    const expired = await project(root, 'expired', meta)
    await writeFile(join(expired, '.dsh-workflow-project.lock'), JSON.stringify({ expiresAt: NOW - 1000 }))
    const live = await project(root, 'live', meta)
    await writeFile(join(live, '.dsh-workflow-project.lock'), JSON.stringify({ expiresAt: NOW + 1000 }))
    const result = await pruneProjects({ root, keepDays: 30, apply: true, now: NOW })
    expect(await exists(expired)).toBe(false)
    expect(await exists(live)).toBe(true)
    expect(result.counts.protectedLock).toBe(1)
    expect(result.counts.deleteProject).toBe(1)
  })

  it('protects a project when any marked run history entry is paused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wfe-project-paused-'))
    dirs.push(root)
    const workspace = await mkdtemp(join(tmpdir(), 'wfe-workspace-'))
    dirs.push(workspace)
    const pausedDir = join(workspace, 'f', 'runs', 'r1')
    const completedDir = join(workspace, 'f', 'runs', 'r2')
    await mkdir(pausedDir, { recursive: true })
    await mkdir(completedDir, { recursive: true })
    await writeFile(join(pausedDir, 'run.json'), JSON.stringify({ status: 'paused' }))
    await writeFile(join(completedDir, 'run.json'), JSON.stringify({ status: 'completed' }))
    const dir = await project(root, 'paused-project', {
      flowId: 'f',
      runId: 'r2',
      workspaceRoot: workspace,
      runs: [
        { flowId: 'f', runId: 'r1', workspaceRoot: workspace },
        { flowId: 'f', runId: 'r2', workspaceRoot: workspace },
      ],
      updatedAt: new Date(NOW - 40 * DAY).toISOString(),
    })
    const result = await pruneProjects({ root, keepDays: 30, apply: true, now: NOW })
    expect(await exists(dir)).toBe(true)
    expect(result.counts.protectedRun).toBe(1)
    expect(result.counts.deleteProject).toBe(0)
  })
})

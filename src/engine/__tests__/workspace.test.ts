import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { refreshProjectMarker, resolveSharedWorkspace, snapshotWorkspace } from '../workspace.ts'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveSharedWorkspace', () => {
  it('returns undefined when the flow does not opt in', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-shared-'))
    tempDirs.push(root)
    expect(await resolveSharedWorkspace(undefined, {}, 'flow', 'run', root)).toBeUndefined()
  })

  it('renders a state path, resolves it against the workspace, and creates it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-shared-'))
    tempDirs.push(root)
    const dir = await resolveSharedWorkspace('{state.projectDir}', { projectDir: 'project' }, 'flow', 'run', root)
    expect(dir).toBe(resolve(root, 'project'))
    expect(existsSync(dir!)).toBe(true)
  })

  it('accepts an absolute path and rejects an empty render', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-shared-'))
    tempDirs.push(root)
    const absolute = join(root, 'absolute-project')
    expect(await resolveSharedWorkspace(absolute, {}, 'flow', 'run', root)).toBe(realpathSync(absolute))
    expect(existsSync(absolute)).toBe(true)
    await expect(resolveSharedWorkspace('{state.missing}', {}, 'flow', 'run', root))
      .rejects.toThrow(/empty path/)
  })

  it('rejects a shared workspace outside the session workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-shared-'))
    const outside = mkdtempSync(join(tmpdir(), 'wfe-outside-'))
    tempDirs.push(root, outside)
    await expect(resolveSharedWorkspace(outside, {}, 'flow', 'run', root))
      .rejects.toThrow(/inside the session workspace/)
  })

  it('does not create a new directory outside the workspace before rejecting it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-shared-'))
    tempDirs.push(root)
    const outside = join(root, '..', `wfe-outside-${process.pid}-${Date.now()}`)
    await expect(resolveSharedWorkspace(outside, {}, 'flow', 'run', root))
      .rejects.toThrow(/inside the session workspace/)
    expect(existsSync(outside)).toBe(false)
  })

  it('snapshots project files deterministically and skips engine lock files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-snapshot-'))
    tempDirs.push(root)
    mkdirSync(join(root, 'paper'))
    writeFileSync(join(root, 'a.txt'), 'alpha')
    writeFileSync(join(root, 'paper', 'paper.md'), 'paper')
    writeFileSync(join(root, '.dsh-workflow-project.lock'), '{}')
    const snapshot = await snapshotWorkspace(root)
    expect(snapshot.artifacts.map(a => a.path)).toEqual(['a.txt', 'paper/paper.md'])
    expect(snapshot.artifacts[0]?.bytes).toBe(5)
    expect(snapshot.artifacts[0]?.sha256).toBe('8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8')
    expect(snapshot.truncated).toBe(false)
  })

  it('refreshes an existing project marker for the current run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wfe-marker-'))
    tempDirs.push(root)
    writeFileSync(join(root, '.dsh-workflow-project.json'), JSON.stringify({ createdAt: '2026-01-01T00:00:00.000Z' }))
    await refreshProjectMarker(root, root, 'flow', 'run')
    const marker = JSON.parse(readFileSync(join(root, '.dsh-workflow-project.json'), 'utf8'))
    expect(marker.flowId).toBe('flow')
    expect(marker.runId).toBe('run')
    expect(marker.workspaceRoot).toBe(root)
    expect(marker.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(typeof marker.updatedAt).toBe('string')
    await refreshProjectMarker(root, root, 'flow', 'run2')
    const next = JSON.parse(readFileSync(join(root, '.dsh-workflow-project.json'), 'utf8'))
    expect(next.runs.map((run: { runId: string }) => run.runId)).toEqual(['run', 'run2'])
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveSharedWorkspace } from '../workspace.ts'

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
    expect(await resolveSharedWorkspace(absolute, {}, 'flow', 'run', root)).toBe(absolute)
    expect(existsSync(absolute)).toBe(true)
    await expect(resolveSharedWorkspace('{state.missing}', {}, 'flow', 'run', root))
      .rejects.toThrow(/empty path/)
  })
})

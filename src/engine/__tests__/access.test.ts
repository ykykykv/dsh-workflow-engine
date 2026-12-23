import { describe, expect, it } from 'vitest'
import { engineMetadataDenial, isWithinRoot, pathAllowedByRoots, workspaceWriteDenial } from '../access.ts'

const base = '/project'

describe('access helpers', () => {
  it('checks directory containment and glob roots', () => {
    expect(isWithinRoot('/project', '/project/solution/a.py')).toBe(true)
    expect(isWithinRoot('/project', '/project/../outside/a.py')).toBe(false)
    expect(pathAllowedByRoots('solution/a.py', base, ['solution/'])).toBe(true)
    expect(pathAllowedByRoots('paper/review-2.md', base, ['paper/review-*.md'])).toBe(true)
    expect(pathAllowedByRoots('paper/paper.md', base, ['paper/review-*.md'])).toBe(false)
    expect(pathAllowedByRoots('outside.txt', base, ['solution/'])).toBe(false)
  })

  it('guards file mutation tools and process tools', () => {
    const roots = ['solution/', '04-code.md']
    expect(workspaceWriteDenial('read', { file_path: 'paper/paper.md' }, base, roots)).toBeUndefined()
    expect(workspaceWriteDenial('write', { file_path: 'solution/a.py' }, base, roots)).toBeUndefined()
    expect(workspaceWriteDenial('write', { file_path: 'paper/paper.md' }, base, roots)).toMatch(/outside/)
    expect(workspaceWriteDenial('apply_patch', {
      input: '*** Begin Patch\n*** Add File: solution/a.py\n+x\n*** End Patch',
    }, base, roots)).toBeUndefined()
    expect(workspaceWriteDenial('apply_patch', {
      input: '*** Begin Patch\n*** Add File: paper/a.md\n+x\n*** End Patch',
    }, base, roots)).toMatch(/outside/)
    expect(workspaceWriteDenial('pwsh', { command: 'x' }, base, roots)).toMatch(/process tool/)
    expect(workspaceWriteDenial('run_workflow', { flow: 'x' }, base, roots)).toMatch(/delegated tool/)
    expect(workspaceWriteDenial('write', { file_path: 'anything.txt' }, base, [])).toMatch(/outside/)
    expect(workspaceWriteDenial('read', { file_path: 'anything.txt' }, base, [])).toBeUndefined()
  })

  it('protects engine lock and marker paths from file tools', () => {
    expect(engineMetadataDenial('write', { file_path: '.dsh-workflow-project.json' }, base))
      .toMatch(/engine metadata/)
    expect(engineMetadataDenial('write', { file_path: 'paper/paper.md' }, base)).toBeUndefined()
    expect(engineMetadataDenial('read', { file_path: '.dsh-workflow-project.lock' }, base)).toBeUndefined()
  })
})

/**
 * Resolve the optional shared member-agent workspace for a flow.
 * @module @deepseek-ai/dsh-workflow-engine/workspace
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { RunArtifact } from './run-meta.ts'
import { renderTemplate } from './template.ts'
import { defaultReaders } from './readers.ts'
import { canonicalPath, isWithinRoot } from './access.ts'

/**
 * Render and prepare the flow's shared workspace template. Returns undefined
 * when the flow does not opt in. Relative results resolve against workspaceRoot.
 */
export async function resolveSharedWorkspace(
  template: string | undefined,
  state: Record<string, unknown>,
  flowId: string,
  runId: string,
  workspaceRoot: string,
): Promise<string | undefined> {
  if (template === undefined) return undefined
  const rendered = renderTemplate(template, { state, flowId, runId }, defaultReaders()).trim()
  if (rendered === '') throw new Error('sharedWorkspace resolved to an empty path')
  const dir = isAbsolute(rendered) ? rendered : resolve(workspaceRoot, rendered)
  const realRoot = await realpath(workspaceRoot).catch(() => resolve(workspaceRoot))
  if (!isWithinRoot(realRoot, canonicalPath(dir))) {
    throw new Error(`sharedWorkspace must stay inside the session workspace: ${dir}`)
  }
  await mkdir(dir, { recursive: true })
  const realDir = await realpath(dir).catch(() => dir)
  if (!isWithinRoot(realRoot, realDir)) {
    throw new Error(`sharedWorkspace must stay inside the session workspace: ${dir}`)
  }
  return realDir
}

/** Refresh an existing project marker so cleanup sees the current run/attempt. */
export async function refreshProjectMarker(
  workspaceRoot: string,
  projectDir: string,
  flowId: string,
  runId: string,
): Promise<void> {
  const path = resolve(projectDir, '.dsh-workflow-project.json')
  let previous: Record<string, unknown>
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
    previous = parsed as Record<string, unknown>
  } catch {
    return
  }
  const existing: Record<string, unknown>[] = Array.isArray(previous.runs)
    ? previous.runs.filter((item): item is Record<string, unknown> =>
      item !== null && typeof item === 'object' && !Array.isArray(item))
    : []
  if (existing.length === 0 && typeof previous.flowId === 'string'
    && typeof previous.runId === 'string' && typeof previous.workspaceRoot === 'string') {
    existing.push({
      flowId: previous.flowId,
      runId: previous.runId,
      workspaceRoot: previous.workspaceRoot,
    })
  }
  const entry = { flowId, runId, workspaceRoot, updatedAt: new Date().toISOString() }
  const runs = existing
    .filter(item => {
      const row = item as { flowId?: unknown; runId?: unknown; workspaceRoot?: unknown }
      return !(row.flowId === flowId && row.runId === runId && row.workspaceRoot === workspaceRoot)
    })
    .concat(entry)
    .slice(-50)
  await writeFile(path, JSON.stringify({
    ...previous,
    flowId,
    runId,
    workspaceRoot,
    updatedAt: new Date().toISOString(),
    runs,
  }, null, 2))
}

const SNAPSHOT_SKIP = new Set(['node_modules', '.git'])

async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    let bytes = 0
    const stream = createReadStream(path)
    stream.on('data', (chunk: string | Buffer) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      hash.update(buffer)
      bytes += buffer.length
    })
    stream.on('end', () => resolveHash({ sha256: hash.digest('hex'), bytes }))
    stream.on('error', reject)
  })
}

/** Snapshot every regular project file (path, SHA-256, bytes, mtime). */
export async function snapshotWorkspace(
  root: string,
  limit = 2000,
): Promise<{ artifacts: RunArtifact[]; truncated: boolean }> {
  const artifacts: RunArtifact[] = []
  let truncated = false

  async function visit(dir: string, rel: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (artifacts.length >= limit) { truncated = true; return }
      if (SNAPSHOT_SKIP.has(entry.name) || entry.name.startsWith('.dsh-workflow-')) continue
      const abs = resolve(dir, entry.name)
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        await visit(abs, childRel)
        continue
      }
      if (!entry.isFile()) continue
      const info = await stat(abs)
      const digest = await hashFile(abs)
      artifacts.push({
        path: childRel,
        sha256: digest.sha256,
        bytes: digest.bytes,
        modifiedAt: info.mtime.toISOString(),
      })
    }
  }

  await visit(root, '')
  return { artifacts, truncated }
}

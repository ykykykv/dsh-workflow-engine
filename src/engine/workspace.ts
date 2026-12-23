/**
 * Resolve the optional shared member-agent workspace for a flow.
 * @module @deepseek-ai/dsh-workflow-engine/workspace
 */
import { mkdir } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { renderTemplate } from './template.ts'
import { defaultReaders } from './readers.ts'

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
  await mkdir(dir, { recursive: true })
  return dir
}

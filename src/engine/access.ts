/**
 * Pure tool-policy helpers for per-agent capability and write-root guards.
 * @module @deepseek-ai/dsh-workflow-engine/access
 */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export function isWithinRoot(root: string, target: string): boolean {
  const rootAbs = resolve(root)
  const targetAbs = resolve(target)
  const rel = relative(rootAbs, targetAbs)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function expandHome(requested: string): string {
  if (requested === '~' || requested.startsWith('~/') || (process.platform === 'win32' && requested.startsWith('~\\'))) {
    return `${homedir()}${requested.slice(1)}`
  }
  return requested
}

/** Resolve the deepest existing ancestor so symlink/junction targets are checked too. */
export function canonicalPath(input: string): string {
  const absolute = resolve(input)
  let current = absolute
  const tail: string[] = []
  for (;;) {
    try {
      return resolve(realpathSync(current), ...tail.reverse())
    } catch { /* walk up until an existing ancestor is found */ }
    const parent = dirname(current)
    if (parent === current) return absolute
    tail.push(basename(current))
    current = parent
  }
}

function canonicalRoot(root: string): string {
  const idx = root.search(/[*?]/)
  if (idx === -1) return toPosix(canonicalPath(root))
  const sepIndex = Math.max(root.lastIndexOf('/', idx), root.lastIndexOf('\\', idx))
  if (sepIndex === -1) return toPosix(resolve(canonicalPath('.'), root))
  const dir = root.slice(0, sepIndex)
  const pattern = root.slice(sepIndex + 1)
  return toPosix(resolve(canonicalPath(dir), pattern))
}

function globToRegExp(pattern: string): RegExp {
  let out = '^'
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*'
        i++
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`${out}$`, process.platform === 'win32' ? 'i' : '')
}

function hasGlob(path: string): boolean {
  return path.includes('*') || path.includes('?')
}

/** Check one written path against relative/absolute roots (files, dirs, or globs). */
export function pathAllowedByRoots(targetPath: string, baseDir: string, roots: readonly string[]): boolean {
  const target = toPosix(canonicalPath(resolve(baseDir, expandHome(targetPath))))
  for (const root of roots) {
    const rootAbs = canonicalRoot(resolve(baseDir, expandHome(root)))
    if (hasGlob(root)) {
      if (globToRegExp(rootAbs).test(target)) return true
    } else if (isWithinRoot(rootAbs, target)) {
      return true
    }
  }
  return false
}

const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
const PROCESS_TOOLS = new Set(['bash', 'pwsh', 'run_code', 'terminal', 'shell', 'exec'])
const DELEGATION_TOOLS = new Set(['run_workflow', 'workflow', 'subagent', 'subagent_fork'])

function patchPaths(input: string): string[] {
  const out: string[] = []
  for (const line of input.split(/\r?\n/)) {
    const m = /^\*\*\* (?:Add File|Update File|Delete File):\s*(.+?)\s*$/.exec(line)
      ?? /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line)
    if (m) out.push(m[1]!)
  }
  return out
}

/**
 * Return a denial reason when a member-agent tool call would write outside its
 * configured roots. `undefined` means allowed.
 */
export function workspaceWriteDenial(
  toolName: string,
  args: unknown,
  baseDir: string,
  roots: readonly string[],
): string | undefined {
  if (PROCESS_TOOLS.has(toolName)) {
    return `workspaceWriteRoots is enforced for file tools; process tool "${toolName}" is denied`
  }
  if (DELEGATION_TOOLS.has(toolName) || toolName.startsWith('team_')) {
    return `workspaceWriteRoots is enforced for file tools; delegated tool "${toolName}" is denied`
  }
  if (!FILE_WRITE_TOOLS.has(toolName)) return undefined
  const obj = args !== null && typeof args === 'object' ? args as Record<string, unknown> : {}
  if (toolName === 'apply_patch') {
    const input = typeof obj.input === 'string' ? obj.input : ''
    const paths = patchPaths(input)
    if (paths.length === 0) return 'apply_patch paths could not be determined under workspaceWriteRoots'
    const denied = paths.find(path => !pathAllowedByRoots(path, baseDir, roots))
    return denied === undefined ? undefined : `write outside workspaceWriteRoots: ${denied}`
  }
  if (toolName === 'str_replace_editor' && obj.command === 'view') return undefined
  const rawPath = typeof obj.file_path === 'string'
    ? obj.file_path
    : typeof obj.path === 'string' ? obj.path : undefined
  if (rawPath === undefined) return `${toolName}: path argument is missing`
  return pathAllowedByRoots(rawPath, baseDir, roots)
    ? undefined
    : `write outside workspaceWriteRoots: ${rawPath}`
}

/** Protect engine-owned project lock/marker files from file-tool edits. */
export function engineMetadataDenial(toolName: string, args: unknown, baseDir: string): string | undefined {
  if (!FILE_WRITE_TOOLS.has(toolName)) return undefined
  const obj = args !== null && typeof args === 'object' ? args as Record<string, unknown> : {}
  if (toolName === 'str_replace_editor' && obj.command === 'view') return undefined
  let paths: string[]
  if (toolName === 'apply_patch') {
    paths = patchPaths(typeof obj.input === 'string' ? obj.input : '')
  } else {
    const rawPath = typeof obj.file_path === 'string'
      ? obj.file_path
      : typeof obj.path === 'string' ? obj.path : undefined
    paths = rawPath === undefined ? [] : [rawPath]
  }
  const denied = paths.find(path => canonicalPath(resolve(baseDir, path))
    .split(/[\\/]/)
    .some(segment => segment.startsWith('.dsh-workflow-')))
  return denied === undefined ? undefined : `engine metadata path is protected: ${denied}`
}

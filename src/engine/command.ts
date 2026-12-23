/**
 * Executor for `command` nodes: a deterministic external step (script / CLI)
 * whose result is JSON (or text) stored in run state.
 *
 * The command runs in the plugin's host process with the user's permissions —
 * the same shell-level trust as a flow's JS modules. No shell is used: the
 * executable is spawned directly with an argument array. Resume is
 * at-least-once, so a command with external side effects must dedupe by the
 * `DSH_WORKFLOW_IDEMPOTENCY_KEY` it receives.
 * @module @deepseek-ai/dsh-workflow-engine/command
 */

import { spawn } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import type { CommandNode } from '../types.ts'

export interface ExecuteCommandOptions {
  /** Working directory for the child process. */
  cwd: string
  /** Argument array (already template-rendered). */
  args: string[]
  /** Complete environment for the child (process.env + node env + DSH_* vars). */
  env: Record<string, string | undefined>
  /** How to parse stdout when the node stores a value. */
  parse: 'json' | 'text'
  /** Kill the child after this many milliseconds (0 = no timeout). */
  timeoutMs: number
  /** Cancellation (run cancel and/or run-budget pause). */
  signal: AbortSignal
  /** Optional argv replacing `run` + `args` (used for sandbox-wrapped commands). */
  argv?: readonly string[]
  /** Cap for stdout and stderr each (default 1 MiB). */
  maxOutputBytes?: number
}

/** Resolve the executable the same way for host and sandboxed execution. */
export function resolveCommandExecutable(run: string, cwd: string): string {
  return isAbsolute(run) || !/[\\/]/.test(run) ? run : resolve(cwd, run)
}

const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Run one command node. Throws on spawn/exit/timeout/parse failure. */
export async function executeCommand(node: CommandNode, options: ExecuteCommandOptions): Promise<{ value?: unknown }> {
  if (options.signal.aborted) throw new Error('command aborted')
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const executable = options.argv?.[0] ?? resolveCommandExecutable(node.run, options.cwd)
  const args = options.argv === undefined ? options.args : options.argv.slice(1)
  const child = spawn(executable, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const out: Buffer[] = []
  const err: Buffer[] = []
  let outBytes = 0
  let errBytes = 0
  let overflow = false
  let timedOut = false
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = (): void => { try { child.kill() } catch { /* already gone */ } }

  const completion = new Promise<number | null>((resolveExit, reject) => {
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }
    child.once('error', (error) => {
      settle(() => reject(new Error(`command failed to start: ${messageOf(error)}`)))
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (overflow) return
      outBytes += chunk.length
      if (outBytes > maxBytes) { overflow = true; try { child.kill() } catch { /* gone */ } return }
      out.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (overflow) return
      errBytes += chunk.length
      if (errBytes > maxBytes) { overflow = true; try { child.kill() } catch { /* gone */ } return }
      err.push(chunk)
    })
    child.once('close', (code) => { settle(() => resolveExit(code)) })
  })

  if (options.timeoutMs > 0) {
    timer = setTimeout(() => { timedOut = true; try { child.kill() } catch { /* gone */ } }, options.timeoutMs)
  }
  options.signal.addEventListener('abort', onAbort, { once: true })

  let code: number | null
  try {
    code = await completion
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    options.signal.removeEventListener('abort', onAbort)
  }

  if (options.signal.aborted) throw new Error('command aborted')
  if (timedOut) throw new Error(`command timed out after ${options.timeoutMs}ms`)
  if (overflow) throw new Error(`command output exceeded ${maxBytes} bytes`)
  const stdout = Buffer.concat(out).toString('utf8')
  const stderr = Buffer.concat(err).toString('utf8')
  if (code !== 0) {
    const tail = stderr.trim().slice(-2000)
    throw new Error(`command exited with code ${code ?? 'null'}${tail === '' ? '' : `: ${tail}`}`)
  }
  if (node.store === undefined) return {}
  if (options.parse === 'text') return { value: stdout.trim() }
  const trimmed = stdout.trim()
  if (trimmed === '') throw new Error('command produced no JSON output')
  try {
    return { value: JSON.parse(trimmed) }
  } catch (error) {
    throw new Error(`command output is not valid JSON: ${messageOf(error)}`)
  }
}

import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeCommand, type ExecuteCommandOptions } from '../command.ts'
import type { CommandNode } from '../../types.ts'

function node(over: Partial<CommandNode> = {}): CommandNode {
  return { kind: 'command', run: process.execPath, ...over }
}

function options(over: Partial<ExecuteCommandOptions> = {}): ExecuteCommandOptions {
  return {
    cwd: process.cwd(),
    args: [],
    env: { ...process.env },
    parse: 'json',
    timeoutMs: 5_000,
    signal: new AbortController().signal,
    ...over,
  }
}

const script = (body: string): string[] => ['-e', body]

describe('command node executor', () => {
  it('parses JSON stdout into the stored value', async () => {
    const result = await executeCommand(
      node({ store: 'out' }),
      options({ args: script('console.log(JSON.stringify({ ok: true, n: 1 }))') }),
    )
    expect(result).toEqual({ value: { ok: true, n: 1 } })
  })

  it('stores trimmed text when parse is text', async () => {
    const result = await executeCommand(
      node({ store: 'out', parse: 'text' }),
      options({ args: script('console.log("hello")'), parse: 'text' }),
    )
    expect(result).toEqual({ value: 'hello' })
  })

  it('passes env and cwd to the child process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wfe-command-'))
    const result = await executeCommand(
      node({ store: 'out' }),
      options({
        cwd: dir,
        env: { ...process.env, WFE_TEST: 'bar' },
        args: script('console.log(JSON.stringify({ env: process.env.WFE_TEST, cwd: process.cwd() }))'),
      }),
    )
    expect(result.value).toMatchObject({ env: 'bar' })
    expect(String((result.value as { cwd: string }).cwd).toLowerCase()).toBe(dir.toLowerCase())
  })

  it('returns no value when the node has no store', async () => {
    const result = await executeCommand(
      node(),
      options({ args: script('console.log("not json")') }),
    )
    expect(result).toEqual({})
  })

  it('fails on non-zero exit and includes stderr', async () => {
    await expect(executeCommand(
      node({ store: 'out' }),
      options({ args: script('console.error("boom"); process.exit(3)') }),
    )).rejects.toThrow(/exited with code 3: .*boom/)
  })

  it('fails on invalid JSON when a store is declared', async () => {
    await expect(executeCommand(
      node({ store: 'out' }),
      options({ args: script('console.log("not json")') }),
    )).rejects.toThrow(/not valid JSON/)
  })

  it('kills the child on timeout', async () => {
    await expect(executeCommand(
      node({ store: 'out' }),
      options({ args: script('setTimeout(() => {}, 10_000)'), timeoutMs: 100 }),
    )).rejects.toThrow(/timed out after 100ms/)
  })

  it('kills the child when the signal aborts', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    await expect(executeCommand(
      node({ store: 'out' }),
      options({ args: script('setTimeout(() => {}, 10_000)'), signal: controller.signal }),
    )).rejects.toThrow(/command aborted/)
  })

  it('rejects an already-aborted signal before spawning', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(executeCommand(node({ store: 'out' }), options({ signal: controller.signal })))
      .rejects.toThrow(/command aborted/)
  })

  it('rejects output above the byte cap', async () => {
    await expect(executeCommand(
      node({ store: 'out' }),
      options({ args: script('console.log("x".repeat(2000))'), maxOutputBytes: 1000 }),
    )).rejects.toThrow(/output exceeded 1000 bytes/)
  })
})

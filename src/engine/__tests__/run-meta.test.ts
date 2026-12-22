import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { runMetaPath, summarizeResult, summaryPath } from '../run-meta.ts'

describe('run metadata/summary helpers', () => {
  it('resolves run.json and summary paths separately', () => {
    expect(runMetaPath('W', 'flow', 'run')).toBe(join('W', 'flow', 'runs', 'run', 'run.json'))
    expect(summaryPath('W', 'flow', 'run')).toBe(join('W', 'flow', 'summaries', 'run.json'))
  })

  it('keeps small results intact and truncates oversized ones with a digest', () => {
    expect(summarizeResult({ a: 1 })).toEqual({ result: { a: 1 } })
    const large = { a: 'x'.repeat(100), b: 2 }
    const summary = summarizeResult(large, 50)
    expect(summary.result).toBeUndefined()
    expect(summary.resultTruncated).toBe(true)
    expect(summary.resultKeys).toEqual(['a', 'b'])
    expect(summary.resultDigest).toMatch(/^[0-9a-f]{64}$/)
  })
})

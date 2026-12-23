import { describe, expect, it } from 'vitest'
import { usageFromEvents } from '../usage.ts'

describe('usage extraction', () => {
  it('derives totalTokens when the provider omits or zeroes it', () => {
    const usage = usageFromEvents([
      { type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 } } },
      { type: 'assistant/message', data: { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 0 } } },
    ])
    expect(usage.totalTokens).toBe(17)
    expect(usage.inputTokens).toBe(11)
    expect(usage.outputTokens).toBe(3)
    expect(usage.cacheReadTokens).toBe(3)
  })

  it('counts usage from failed assistant/attempt stream chunks', () => {
    const usage = usageFromEvents([
      {
        type: 'assistant/attempt',
        data: {
          stream: [
            { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 4, outputTokens: 1 } } },
          ],
        },
      },
    ])
    expect(usage.totalTokens).toBe(5)
  })

  it('does not double count a usage chunk already summarized on assistant/message', () => {
    const usage = usageFromEvents([
      {
        type: 'assistant/message',
        data: {
          usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
          stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } } }],
        },
      },
    ])
    expect(usage.totalTokens).toBe(10)
  })
})

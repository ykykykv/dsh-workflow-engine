import { describe, expect, it } from 'vitest'
import { resolveAgentPolicy } from '../policy.ts'

describe('resolveAgentPolicy', () => {
  it('defaults to hidden sessions with a run transcript', () => {
    expect(resolveAgentPolicy({})).toEqual({ hidden: true, transcript: 'run' })
  })

  it('applies flow defaults', () => {
    expect(resolveAgentPolicy({}, { defaultVisibility: 'listed', defaultTranscript: 'none' }))
      .toEqual({ hidden: false, transcript: 'none' })
  })

  it('lets an agent override flow defaults', () => {
    expect(resolveAgentPolicy(
      { visibility: 'listed', transcript: 'none' },
      { defaultVisibility: 'hidden', defaultTranscript: 'run' },
    )).toEqual({ hidden: false, transcript: 'none' })
  })

  it('treats an agent field as authoritative over a conflicting flow default', () => {
    expect(resolveAgentPolicy({ visibility: 'hidden' }, { defaultVisibility: 'listed' }).hidden).toBe(true)
  })
})

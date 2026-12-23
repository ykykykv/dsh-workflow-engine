// Normalize the agent's plan into exactly one inspect step and one summarize step.
export default ({ state }) => {
  const steps = Array.isArray(state.plan?.steps) ? state.plan.steps : []
  const chosen = []
  const seen = new Set()
  for (const step of steps) {
    if (!step || (step.action !== 'inspect' && step.action !== 'summarize') || seen.has(step.action)) continue
    seen.add(step.action)
    chosen.push({
      action: step.action,
      note: typeof step.note === 'string' && step.note.trim() !== ''
        ? step.note
        : `${step.action}: ${String(state.goal ?? '')}`,
    })
    if (chosen.length === 2) break
  }
  for (const action of ['inspect', 'summarize']) {
    if (seen.has(action)) continue
    chosen.push({ action, note: `${action}: ${String(state.goal ?? '')}` })
    seen.add(action)
  }
  return { patch: { plan: { steps: chosen.slice(0, 2) } } }
}

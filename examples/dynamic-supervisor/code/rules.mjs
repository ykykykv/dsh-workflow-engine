export function chooseAction(ledger) {
  const attempts = Array.isArray(ledger?.attempts) ? ledger.attempts.length : 0
  return attempts % 2 === 0 ? 'inspect' : 'summarize'
}

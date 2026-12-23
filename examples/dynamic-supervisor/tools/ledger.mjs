import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const [mode, file, goal, action, resultText] = process.argv.slice(2)
let ledger = { goal, attempts: [], status: 'open' }
if (file && existsSync(file)) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && parsed.goal === goal) ledger = parsed
  } catch { /* start with a fresh ledger on a corrupt file */ }
}

if (mode === 'load') {
  console.log(JSON.stringify(ledger))
  process.exit(0)
}

if (mode === 'record') {
  let result
  try { result = resultText === undefined ? undefined : JSON.parse(resultText) } catch { result = resultText }
  ledger.attempts = Array.isArray(ledger.attempts) ? ledger.attempts : []
  ledger.attempts.push({ action, result })
  ledger.status = ledger.attempts.length >= 2 ? 'done' : 'open'
  writeFileSync(file, JSON.stringify(ledger, null, 2))
  console.log(JSON.stringify(ledger))
  process.exit(0)
}

console.error('dynamic-supervisor ledger: expected mode load|record')
process.exit(1)

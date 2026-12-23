#!/usr/bin/env node
import { pruneProjects } from './prune-projects-lib.mjs'

const args = process.argv.slice(2)
const opts = { root: undefined, keepDays: 30, flow: undefined, apply: false, help: false }
try {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--apply') opts.apply = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--root' || arg === '--flow' || arg === '--keep-days') {
      const value = args[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`)
      if (arg === '--root') opts.root = value
      else if (arg === '--flow') opts.flow = value
      else opts.keepDays = Number(value)
      i++
    }
    else throw new Error(`unknown argument ${arg}`)
  }
  if (opts.help) {
    console.log('usage: node scripts/prune-projects.mjs --root <dir> [--flow <name>] [--keep-days 30] [--apply]')
    process.exit(0)
  }
  if (opts.root === undefined) throw new Error('--root is required')
  const result = await pruneProjects({ ...opts, log: console.log })
  console.log(`\n${opts.apply ? 'applied' : 'dry-run'}: projects=${result.counts.deleteProject} locked=${result.counts.protectedLock} activeRuns=${result.counts.protectedRun}`)
} catch (error) {
  console.error(`prune-projects: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

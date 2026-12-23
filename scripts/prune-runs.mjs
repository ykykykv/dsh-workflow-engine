#!/usr/bin/env node
/**
 * Manual cleanup for workflow run artifacts. Defaults to a dry run.
 * See prune-runs-lib.mjs for retention and safety semantics.
 *
 * Usage:
 *   node scripts/prune-runs.mjs --workspace D:\repo [--flow name]
 *       [--keep-days 30] [--keep-runs 20] [--apply]
 */
import { pruneRuns, PRUNE_DEFAULTS } from './prune-runs-lib.mjs'

function parseArgs(argv) {
  const opts = {
    workspace: process.cwd(),
    flow: undefined,
    keepDays: PRUNE_DEFAULTS.keepDays,
    keepRuns: PRUNE_DEFAULTS.keepRuns,
    apply: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') opts.apply = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--workspace') opts.workspace = argv[++i]
    else if (arg === '--flow') opts.flow = argv[++i]
    else if (arg === '--keep-days') opts.keepDays = Number(argv[++i])
    else if (arg === '--keep-runs') opts.keepRuns = Number(argv[++i])
    else throw new Error(`unknown argument ${arg}`)
  }
  return opts
}

let opts
try {
  opts = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(`prune-runs: ${error.message}`)
  process.exit(2)
}
if (opts.help) {
  console.log('usage: node scripts/prune-runs.mjs --workspace <dir> [--flow <name>] [--keep-days 30] [--keep-runs 20] [--apply]')
  process.exit(0)
}
if (typeof opts.workspace !== 'string' || opts.workspace === '') {
  console.error('prune-runs: --workspace is required')
  process.exit(2)
}
try {
  await pruneRuns({
    workspace: opts.workspace,
    flow: opts.flow,
    keepDays: opts.keepDays,
    keepRuns: opts.keepRuns,
    apply: opts.apply,
    log: console.log,
  })
} catch (error) {
  console.error(`prune-runs: ${error.message}`)
  process.exit(2)
}

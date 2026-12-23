import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const projectDir = process.env.WFE_PROJECT
if (!projectDir) throw new Error('WFE_PROJECT is required')
const problem = process.env.WFE_PROBLEM ?? ''

for (const dir of ['paper', 'solution', 'scout', 'research']) {
  mkdirSync(join(projectDir, dir), { recursive: true })
}
writeFileSync(join(projectDir, 'problem.md'), `# Problem\n\n${problem}\n`)
let createdAt = new Date().toISOString()
const markerPath = join(projectDir, '.dsh-workflow-project.json')
if (existsSync(markerPath)) {
  try {
    const previous = JSON.parse(readFileSync(markerPath, 'utf8'))
    if (typeof previous.createdAt === 'string') createdAt = previous.createdAt
  } catch { /* overwrite corrupt metadata */ }
}
writeFileSync(markerPath, JSON.stringify({
  flowId: process.env.DSH_WORKFLOW_FLOW_ID,
  runId: process.env.DSH_WORKFLOW_RUN_ID,
  workspaceRoot: process.env.DSH_WORKFLOW_RUN_DIR
    ? resolve(process.env.DSH_WORKFLOW_RUN_DIR, '..', '..', '..')
    : undefined,
  createdAt,
  updatedAt: new Date().toISOString(),
}, null, 2))
console.log(JSON.stringify({ projectDir, problemChars: problem.length }))

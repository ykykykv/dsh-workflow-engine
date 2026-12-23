import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const projectDir = process.env.WFE_PROJECT
if (!projectDir) throw new Error('WFE_PROJECT is required')
const problem = process.env.WFE_PROBLEM ?? ''

mkdirSync(join(projectDir, 'paper'), { recursive: true })
mkdirSync(join(projectDir, 'solution'), { recursive: true })
writeFileSync(join(projectDir, 'problem.md'), `# Problem\n\n${problem}\n`)
console.log(JSON.stringify({ projectDir, problemChars: problem.length }))

import { describe, expect, it } from 'vitest'
import { extractRelativeImports } from '../imports.ts'

describe('relative import scanner', () => {
  it('finds static, dynamic-literal and require imports while ignoring comments/strings', () => {
    const source = `
      import x from './a.js'
      import { y } from "../b"
      import './side.mjs'
      export { z } from './c.js'
      export * from './d.js'
      export * as ns from './e.js'
      const f = await import('./f.js')
      const g = require('./g.cjs')
      // import './commented.js'
      /* export * from './commented2.js' */
      const s = "import './in-string.js'"
      import bare from 'some-package'
      const dynamic = await import(name)
      const template = await import(\`./template-\${name}.js\`)
    `
    expect(extractRelativeImports(source)).toEqual([
      './a.js', '../b', './side.mjs', './c.js', './d.js', './e.js', './f.js', './g.cjs',
    ])
  })

  it('deduplicates specifiers', () => {
    const source = "import './x.js'\nimport './x.js'"
    expect(extractRelativeImports(source)).toEqual(['./x.js'])
  })
})

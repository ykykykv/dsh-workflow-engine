/**
 * Lightweight local-import scanner for the workflow bundle hash.
 *
 * This is intentionally a small token scanner, not a full JS parser: it skips
 * comments and string/template literals, then looks for static relative
 * import/re-export specifiers, literal dynamic `import('...')`, and
 * `require('...')`. Dynamic expressions and files read at runtime are covered
 * by the explicit `dependencies` fields instead.
 * @module @deepseek-ai/dsh-workflow-engine/imports
 */

type Token = { type: 'id' | 'string' | 'punct'; value: string }

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const n = source.length
  const isIdStart = (ch: string): boolean => /[A-Za-z_$]/.test(ch)
  const isIdPart = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)
  const readString = (quote: string): string => {
    let value = ''
    i++
    while (i < n) {
      const ch = source[i]!
      if (ch === '\\') {
        const next = source[i + 1]
        if (next === undefined) break
        // Keep the common escapes good enough for filesystem specifiers.
        const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '\\': '\\', "'": "'", '"': '"' }
        value += escapes[next] ?? next
        i += 2
        continue
      }
      if (ch === quote) { i++; break }
      value += ch
      i++
    }
    return value
  }
  while (i < n) {
    const ch = source[i]!
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < n && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      continue
    }
    if (ch === "'" || ch === '"') {
      tokens.push({ type: 'string', value: readString(ch) })
      continue
    }
    if (ch === '`') {
      // Skip the whole template (including ${...}) — dynamic cases belong to
      // the explicit dependency list.
      i++
      while (i < n) {
        const c = source[i]!
        if (c === '\\') { i += 2; continue }
        if (c === '`') { i++; break }
        i++
      }
      tokens.push({ type: 'string', value: '' })
      continue
    }
    if (isIdStart(ch)) {
      let j = i + 1
      while (j < n && isIdPart(source[j]!)) j++
      tokens.push({ type: 'id', value: source.slice(i, j) })
      i = j
      continue
    }
    tokens.push({ type: 'punct', value: ch })
    i++
  }
  return tokens
}

function findFromString(tokens: Token[], start: number): string | undefined {
  let braces = 0
  for (let j = start; j < Math.min(tokens.length, start + 200); j++) {
    const token = tokens[j]!
    if (token.type === 'punct') {
      if (token.value === '{') braces++
      else if (token.value === '}') braces = Math.max(0, braces - 1)
      else if (token.value === ';' && braces === 0) return undefined
      continue
    }
    if (token.type === 'id' && token.value === 'from' && braces === 0) {
      const next = tokens[j + 1]
      return next?.type === 'string' ? next.value : undefined
    }
  }
  return undefined
}

/** Return local relative import/re-export/require specifiers, in source order. */
export function extractRelativeImports(source: string): string[] {
  const tokens = tokenize(source)
  const found: string[] = []
  const add = (value: string): void => {
    if (value.startsWith('.')) found.push(value)
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type !== 'id') continue
    const next = tokens[i + 1]
    if (token.value === 'import') {
      if (next?.type === 'string') { add(next.value); continue }
      if (next?.type === 'punct' && next.value === '(') {
        const arg = tokens[i + 2]
        if (arg?.type === 'string' && arg.value !== '') add(arg.value)
        continue
      }
      if (next?.type === 'punct' && next.value === '.') continue
      const spec = findFromString(tokens, i + 1)
      if (spec !== undefined) add(spec)
      continue
    }
    if (token.value === 'export') {
      let j = i + 1
      if (tokens[j]?.type === 'id' && tokens[j]!.value === 'type') j++
      const lead = tokens[j]
      if (lead?.type === 'punct' && (lead.value === '*' || lead.value === '{')) {
        const spec = findFromString(tokens, j + 1)
        if (spec !== undefined) add(spec)
      }
      continue
    }
    if (token.value === 'require') {
      const open = tokens[i + 1]
      const arg = tokens[i + 2]
      const close = tokens[i + 3]
      if (open?.type === 'punct' && open.value === '('
        && arg?.type === 'string' && arg.value !== ''
        && close?.type === 'punct' && close.value === ')') {
        add(arg.value)
      }
    }
  }
  return [...new Set(found)]
}

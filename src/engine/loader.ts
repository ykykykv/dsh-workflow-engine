/**
 * Loader: resolve a flow by path (primary), built-in name, or configured
 * default, dynamically importing the JS data modules (agents + flow spec),
 * then run the validation gate. Dynamic import executes code — shell-level
 * trust model.
 * @module @deepseek-ai/dsh-workflow-engine/loader
 */

import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readFile, readdir, stat } from 'node:fs/promises'
import type { AgentConfig, BundleFile, FlowNode, FlowSpec, StateShape } from '../types.ts'
import { childRefs, validateAgents, validateCapabilityAggregate, validateFlowSpec } from './validate.ts'
import { defaultReaders } from './readers.ts'
import { importFresh } from './import-fresh.ts'
import { extractRelativeImports } from './imports.ts'
import { hashSpec } from './checkpoint.ts'

/** Cap for `@file:` input expansion. */
const MAX_FILE_INPUT_BYTES = 1024 * 1024

/** Persona file extensions tried for `personaRef`. */
const PERSONA_EXTENSIONS = ['.md', '.markdown', '.txt']

/** Absolute path to the package's shipped `examples/` directory. */
function examplesDir(): string {
  return fileURLToPath(new URL('../../examples/', import.meta.url))
}

/** List the shipped built-in flow names (directories with agents.js + flow.spec.js). */
export async function listBuiltins(): Promise<string[]> {
  const names: string[] = []
  let entries: { isDirectory(): boolean; name: string }[]
  try {
    entries = await readdir(examplesDir(), { withFileTypes: true }) as unknown as { isDirectory(): boolean; name: string }[]
  } catch {
    return names
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (await exists(join(examplesDir(), e.name, 'flow.spec.js'))) names.push(e.name)
  }
  return names.sort()
}

export interface LoadedFlow {
  spec: FlowSpec
  agents: Record<string, AgentConfig>
  dir: string
  name: string
  input: Record<string, unknown>
  /** External files this flow references (code modules, persona files), by content. */
  bundle: BundleFile[]
  /** Statically reachable child flows (recursively), retained for capability/approval inspection. */
  subflows?: LoadedFlow[]
}

export interface LoadOptions {
  /** Explicit path or name; defaults to config.defaultExample. */
  flow?: string
  defaultName?: string
  /** Base for relative paths; defaults to process.cwd(). */
  baseDir?: string
  input?: unknown
  /** Internal/hash-only loads skip the input shape check; structural validation still runs. */
  validateInput?: boolean
}

export async function loadFlow(opts: LoadOptions): Promise<LoadedFlow> {
  return await loadFlowInternal(opts, new Set())
}

async function loadFlowInternal(opts: LoadOptions, seenDirs: ReadonlySet<string>): Promise<LoadedFlow> {
  const ref = (opts.flow ?? opts.defaultName ?? '').trim()
  if (ref === '') throw new Error('run_workflow: no flow specified and no defaultExample configured')
  const baseDir = opts.baseDir ?? process.cwd()

  let dir: string
  let asBuiltIn = false
  if (isAbsolute(ref) || ref.startsWith('.') || ref.includes('\\') || ref.includes('/')) {
    dir = resolve(baseDir, ref)
  } else {
    // Built-in name → the package's shipped examples/<name>.
    dir = join(examplesDir(), ref)
    asBuiltIn = true
    if (!(await exists(join(dir, 'agents.js'))) && !(await exists(join(dir, 'flow.spec.js')))) {
      dir = resolve(baseDir, ref)
      asBuiltIn = false
    }
  }

  if (!(await exists(dir))) {
    const hint = asBuiltIn
      ? ` (built-in "${ref}" has no examples/${ref} directory)`
      : await builtInHint(ref)
    throw new Error(`run_workflow: flow not found at "${dir}"${hint}`)
  }
  const agentsPath = join(dir, 'agents.js')
  const specPath = join(dir, 'flow.spec.js')
  if (!(await exists(agentsPath))) throw new Error(`run_workflow: flow directory "${dir}" is missing agents.js`)
  if (!(await exists(specPath))) throw new Error(`run_workflow: flow directory "${dir}" is missing flow.spec.js`)
  if (seenDirs.has(dir)) throw new Error(`run_workflow: subflow cycle detected at "${dir}"`)

  const [agentsModule, specModule] = await Promise.all([importSafe(agentsPath), importSafe(specPath)])
  const agents = (agentsModule?.['agents'] ?? {}) as Record<string, AgentConfig>
  const rawSpec = specModule?.['default'] ?? specModule?.['spec']
  if (rawSpec === undefined || typeof rawSpec !== 'object') {
    throw new Error(`run_workflow: ${specPath} did not export a spec (default or named)`)
  }
  const spec = rawSpec as FlowSpec

  const input = await expandInput(opts.input, baseDir, spec.state)

  const a = validateAgents(agents)
  if (!a.ok) throw new Error(`run_workflow: invalid agents config:\n${a.errors.join('\n')}`)
  const v = validateFlowSpec(spec, agents, input, defaultReaders(), opts.validateInput !== false)
  if (!v.ok) throw new Error(`run_workflow: invalid flow spec "${spec.name}":\n${v.errors.join('\n')}`)

  // Resolve the flow bundle: persona files become inline text, code modules are
  // recorded by content so a changed module moves the spec hash (and blocks a
  // resume that would otherwise mix old and new code).
  const bundle: BundleFile[] = []
  const resolvedAgents = await resolvePersonas(agents, dir, bundle)
  await collectCodeModules(spec, dir, bundle)
  await collectAgentBundles(resolvedAgents, dir, bundle)
  await collectFlowDependencies(spec, dir, bundle)
  const childSeenDirs = new Set(seenDirs)
  childSeenDirs.add(dir)
  const subflows = await collectSubflowBundles(spec, dir, baseDir, bundle, childSeenDirs)
  if (spec.capabilities !== undefined && subflows.length > 0) {
    const aggregateErrors: string[] = []
    validateCapabilityAggregate(spec, resolvedAgents, subflows, aggregateErrors)
    if (aggregateErrors.length > 0) {
      throw new Error(`run_workflow: invalid flow spec "${spec.name}":\n${aggregateErrors.join('\n')}`)
    }
  }
  const unique = [...new Map(bundle.map(entry => [entry.file, entry])).values()]
  unique.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0))

  return { spec, agents: resolvedAgents, dir, name: spec.name, input, bundle: unique, subflows }
}

/** Hash one file's bytes and describe it relative to the flow directory. */
async function bundleEntry(flowDir: string, file: string): Promise<BundleFile> {
  const bytes = await readFile(file)
  const rel = relative(flowDir, file)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`run_workflow: referenced file "${file}" is outside the flow directory "${flowDir}"`)
  }
  return { file: rel.split(sep).join('/'), sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength }
}

/** Hash one file that may live outside the flow directory (per-agent tools/skills). */
async function bundleEntryAny(flowDir: string, file: string): Promise<BundleFile> {
  const bytes = await readFile(file)
  const rel = relative(flowDir, file)
  const label = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    ? rel.split(sep).join('/')
    : file.split(sep).join('/')
  return { file: label, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength }
}

/** Label a newly declared dependency/file portably (relative to the flow dir, incl. `..`). */
async function bundleEntryPortable(flowDir: string, file: string): Promise<BundleFile> {
  const bytes = await readFile(file)
  const rel = relative(flowDir, file)
  const label = isAbsolute(rel) ? file.split(sep).join('/') : rel.split(sep).join('/')
  return { file: label, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength }
}

async function isFile(file: string): Promise<boolean> {
  try {
    const st = await stat(file)
    return st.isFile()
  } catch {
    return false
  }
}

/** Hash a module plus every local relative import it reaches. */
async function collectModuleGraph(
  entry: string,
  flowDir: string,
  bundle: BundleFile[],
  visited: Set<string>,
  entryLabel: (flowDir: string, file: string) => Promise<BundleFile>,
): Promise<void> {
  const visit = async (file: string, label: (flowDir: string, file: string) => Promise<BundleFile>): Promise<void> => {
    if (visited.has(file)) return
    visited.add(file)
    bundle.push(await label(flowDir, file))
    const source = await readFile(file, 'utf8')
    for (const specifier of extractRelativeImports(source)) {
      const dep = await resolveImportFile(file, specifier)
      if (dep === undefined) {
        throw new Error(`run_workflow: import "${specifier}" from "${file}" could not be resolved`)
      }
      await visit(dep, bundleEntryImport)
    }
  }
  await visit(entry, entryLabel)
}

async function resolveImportFile(fromFile: string, specifier: string): Promise<string | undefined> {
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [
    base,
    ...[".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".json"].map(ext => base + ext),
    ...["index.js", "index.mjs", "index.cjs", "index.ts", "index.mts", "index.cts"].map(name => join(base, name)),
  ]
  if (specifier.endsWith('.js')) candidates.push(base.slice(0, -3) + '.ts')
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate
  }
  return undefined
}

async function bundleEntryImport(flowDir: string, file: string): Promise<BundleFile> {
  const rel = relative(flowDir, file)
  return rel === '' || rel.startsWith('..') || isAbsolute(rel)
    ? await bundleEntryAny(flowDir, file)
    : await bundleEntry(flowDir, file)
}

/** Hash every file of a per-agent tool module or skill folder. Tools include
 * local transitive imports; skills are hashed as complete folders. */
async function collectAgentBundles(
  agents: Record<string, AgentConfig>,
  flowDir: string,
  bundle: BundleFile[],
): Promise<void> {
  const moduleVisited = new Set<string>()
  const addDirectory = async (folder: string): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true })
    for (const entry of entries) {
      const child = join(folder, entry.name)
      if (entry.isDirectory()) await addDirectory(child)
      else if (entry.isFile()) bundle.push(await bundleEntryAny(flowDir, child))
    }
  }
  for (const [id, agent] of Object.entries(agents)) {
    for (const tool of agent.tools ?? []) {
      if (!(await exists(tool))) throw new Error(`run_workflow: agent "${id}" tool module not found at "${tool}"`)
      await collectModuleGraph(tool, flowDir, bundle, moduleVisited, bundleEntryAny)
    }
    for (const skill of agent.skills ?? []) {
      if (!(await exists(skill))) throw new Error(`run_workflow: agent "${id}" skill folder not found at "${skill}"`)
      await addDirectory(skill)
    }
  }
}

/** Resolve `personaRef` fields to their file text, recording each file. */
async function resolvePersonas(
  agents: Record<string, AgentConfig>,
  flowDir: string,
  bundle: BundleFile[],
): Promise<Record<string, AgentConfig>> {
  const out: Record<string, AgentConfig> = {}
  for (const [id, agent] of Object.entries(agents)) {
    if (agent.personaRef === undefined) {
      out[id] = agent
      continue
    }
    const candidates = PERSONA_EXTENSIONS.map(ext => join(flowDir, 'personas', `${agent.personaRef}${ext}`))
    let found: string | undefined
    for (const candidate of candidates) {
      if (await exists(candidate)) { found = candidate; break }
    }
    if (found === undefined) {
      throw new Error(
        `run_workflow: agent "${id}" personaRef "${agent.personaRef}" not found; tried `
        + candidates.map(c => `"${relative(flowDir, c).split(sep).join('/')}"`).join(', '),
      )
    }
    const text = await readFile(found, 'utf8')
    bundle.push(await bundleEntry(flowDir, found))
    out[id] = { ...agent, persona: text }
  }
  return out
}

/** Walk every code node (named or inline) and record its module graph. */
async function collectCodeModules(spec: FlowSpec, flowDir: string, bundle: BundleFile[]): Promise<void> {
  const seen = new Set<FlowNode | string>()
  const moduleVisited = new Set<string>()
  const walk = async (ref: string | FlowNode): Promise<void> => {
    if (seen.has(ref)) return
    seen.add(ref)
    const node = typeof ref === 'string' ? spec.nodes[ref] : ref
    if (node === undefined) return
    if (node.kind === 'code' && typeof node.run !== 'string') {
      const modulePath = node.run.module
      const absolute = resolve(flowDir, modulePath)
      if (!(await exists(absolute))) {
        throw new Error(`run_workflow: code node module "${modulePath}" not found at "${absolute}"`)
      }
      await collectModuleGraph(absolute, flowDir, bundle, moduleVisited, bundleEntry)
    }
    for (const child of childRefs(node)) await walk(child)
  }
  await walk(spec.entry)
}

const DEPENDENCY_EXCLUDED_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv'])

/** Hash explicit flow/command dependencies plus a local command `run` file when
 * it can be resolved statically. */
async function collectFlowDependencies(spec: FlowSpec, flowDir: string, bundle: BundleFile[]): Promise<void> {
  const addDirectory = async (folder: string): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true })
    for (const entry of entries) {
      const child = join(folder, entry.name)
      if (entry.isDirectory()) {
        if (!DEPENDENCY_EXCLUDED_DIRS.has(entry.name)) await addDirectory(child)
      } else if (entry.isFile()) {
        bundle.push(await bundleEntryPortable(flowDir, child))
      }
    }
  }
  const addPath = async (path: string, original: string): Promise<void> => {
    let st
    try {
      st = await stat(path)
    } catch {
      throw new Error(`run_workflow: dependency "${original}" not found at "${path}"`)
    }
    if (st.isDirectory()) await addDirectory(path)
    else if (st.isFile()) bundle.push(await bundleEntryPortable(flowDir, path))
    else throw new Error(`run_workflow: dependency "${original}" is not a file or directory (${path})`)
  }
  const addDeclared = async (dep: string): Promise<void> => {
    const path = isAbsolute(dep) ? dep : resolve(flowDir, dep)
    await addPath(path, dep)
  }
  for (const dep of spec.dependencies ?? []) await addDeclared(dep)

  const walk = async (ref: string | FlowNode): Promise<void> => {
    const seen = new Set<FlowNode | string>()
    const visit = async (item: string | FlowNode): Promise<void> => {
      if (seen.has(item)) return
      seen.add(item)
      const node = typeof item === 'string' ? spec.nodes[item] : item
      if (node === undefined) return
      if (node.kind === 'command') {
        for (const dep of node.dependencies ?? []) await addDeclared(dep)
        const run = node.run
        if (isAbsolute(run)) {
          if (await isFile(run)) bundle.push(await bundleEntryPortable(flowDir, run))
        } else if (/[\\/]/.test(run) && (node.cwd === undefined || !/[{}]/.test(node.cwd))) {
          const cwd = node.cwd === undefined ? flowDir : resolve(flowDir, node.cwd)
          const candidate = resolve(cwd, run)
          if (await isFile(candidate)) bundle.push(await bundleEntryPortable(flowDir, candidate))
        }
      }
      for (const child of childRefs(node)) await visit(child)
    }
    await visit(ref)
  }
  await walk(spec.entry)
}

/** Resolve a subflow reference using the same policy as runtime. */
export async function resolveSubflowDir(ref: string, parentDir: string, baseDir: string): Promise<string> {
  const trimmed = ref.trim()
  if (trimmed === '') throw new Error('run_workflow: subflow reference must be non-empty')
  if (isAbsolute(trimmed) || trimmed.startsWith('.') || trimmed.includes('/') || trimmed.includes('\\')) {
    return resolve(parentDir, trimmed)
  }
  const sibling = join(parentDir, trimmed)
  if (await exists(join(sibling, 'agents.js')) && await exists(join(sibling, 'flow.spec.js'))) return sibling
  const builtIn = join(examplesDir(), trimmed)
  if (await exists(join(builtIn, 'agents.js')) && await exists(join(builtIn, 'flow.spec.js'))) return builtIn
  return resolve(baseDir, trimmed)
}

/** Recursively hash every statically reachable subflow (semantic spec/agents +
 * bundle, including its own subflows and declared dependencies). */
async function collectSubflowBundles(
  spec: FlowSpec,
  flowDir: string,
  baseDir: string,
  bundle: BundleFile[],
  seenDirs: ReadonlySet<string>,
): Promise<LoadedFlow[]> {
  const seen = new Set<FlowNode | string>()
  const childHashes = new Map<string, string>()
  const children: LoadedFlow[] = []
  const walk = async (ref: string | FlowNode): Promise<void> => {
    if (seen.has(ref)) return
    seen.add(ref)
    const node = typeof ref === 'string' ? spec.nodes[ref] : ref
    if (node === undefined) return
    if (node.kind === 'flow') {
      const childDir = await resolveSubflowDir(node.flow, flowDir, baseDir)
      let childHash = childHashes.get(childDir)
      if (childHash === undefined) {
        const child = await loadFlowInternal(
          { flow: childDir, baseDir, validateInput: false },
          seenDirs,
        )
        childHash = hashSpec(child.spec, child.agents, child.bundle)
        childHashes.set(childDir, childHash)
        children.push(child)
      }
      bundle.push({ file: `subflow:${node.flow}`, sha256: childHash, bytes: 0 })
    }
    for (const child of childRefs(node)) await walk(child)
  }
  await walk(spec.entry)
  return children
}

/**
 * Expand `@file:<path>` input values: the file's text (txt/markdown) becomes
 * the field's value. Relative paths resolve against baseDir; absolute allowed.
 * Missing/oversized files fail loud.
 *
 * Fields the spec marks `path: true` are resolved to absolute paths against
 * baseDir (the session workspace). Member agents run with their own
 * run-isolated cwd, so a value like `./README.md` must arrive absolute or the
 * agent would look for it inside its own empty workspace.
 */
async function expandInput(input: unknown, baseDir: string, state: StateShape): Promise<Record<string, unknown>> {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) return { ...(input as Record<string, unknown>) }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.startsWith('@file:')) {
      const ref = value.slice('@file:'.length).trim()
      const target = isAbsolute(ref) ? ref : resolve(baseDir, ref)
      if (!(await exists(target))) throw new Error(`run_workflow: input.${key} @file: file not found at "${target}"`)
      let text: string
      try {
        const buf = await readFile(target)
        if (buf.byteLength > MAX_FILE_INPUT_BYTES) {
          throw new Error(`run_workflow: input.${key} @file: "${target}" exceeds the 1 MiB cap`)
        }
        text = buf.toString('utf8')
      } catch (error) {
        throw new Error(`run_workflow: input.${key} @file: failed to read "${target}": ${String(error)}`)
      }
      out[key] = text
    } else if (typeof value === 'string' && value !== '' && state[key]?.path === true && !isAbsolute(value)) {
      out[key] = resolve(baseDir, value)
    } else {
      out[key] = value
    }
  }
  return out
}

/** Import one flow data module, busting the ESM cache when its content changed. */
async function importSafe(url: string): Promise<Record<string, unknown> | undefined> {
  try {
    return await importFresh<Record<string, unknown>>(url)
  } catch (error) {
    throw new Error(`run_workflow: failed to load ${url}: ${String(error)}`)
  }
}

async function exists(p: string): Promise<boolean> {
  try { const { access } = await import('node:fs/promises'); await access(p); return true } catch { return false }
}

/** When a path fails to resolve but a built-in of the same name exists, tell the
 * caller to drop the path prefix (avoids the "searched the wrong place" trap). */
async function builtInHint(ref: string): Promise<string> {
  const base = ref.replace(/^\.\//, '').replace(/[\\/]+$/, '')
  if (base === '') return ''
  const builtins = await listBuiltins()
  return builtins.includes(base)
    ? ` (a built-in "${base}" exists — if you meant the built-in, drop the path prefix: flow: '${base}')`
    : ` (available built-ins: ${builtins.join(', ') || 'none'})`
}

export { dirname }

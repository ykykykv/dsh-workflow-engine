/**
 * Derive a deterministic capability manifest from a flow spec and its agents.
 * The manifest is shown to the user before task approval and stored with the
 * run; it is descriptive, while declared `capabilities` constraints are
 * validated.
 * @module @deepseek-ai/dsh-workflow-engine/capabilities
 */
import { createHash } from 'node:crypto'
import type {
  AgentConfig,
  CapabilityManifest,
  FlowNode,
  FlowSpec,
} from '../types.ts'

interface NodeFacts {
  codeNodes: number
  hostCommands: string[]
  sandboxedCommands: string[]
}

function walkRefs(
  refs: readonly (string | FlowNode)[],
  facts: NodeFacts,
  seenInline: Set<FlowNode>,
): void {
  for (const ref of refs) {
    if (typeof ref === 'string') continue
    if (seenInline.has(ref)) continue
    seenInline.add(ref)
    walkNode(ref, facts, seenInline)
  }
}

function walkNode(node: FlowNode, facts: NodeFacts, seenInline: Set<FlowNode>): void {
  switch (node.kind) {
    case 'code':
      facts.codeNodes++
      break
    case 'command':
      if (node.sandbox === undefined) facts.hostCommands.push(node.run)
      else facts.sandboxedCommands.push(node.run)
      break
    case 'sequence':
      walkRefs(node.nodes, facts, seenInline)
      break
    case 'branch':
      walkRefs(Array.isArray(node.then) ? node.then : [node.then], facts, seenInline)
      if (node.else !== undefined) walkRefs(Array.isArray(node.else) ? node.else : [node.else], facts, seenInline)
      break
    case 'parallel':
      for (const branch of node.branches) walkRefs(branch, facts, seenInline)
      break
    case 'map':
      walkRefs(node.forEach, facts, seenInline)
      break
    case 'loop':
      walkRefs(node.body, facts, seenInline)
      break
    case 'decision':
      for (const ref of Object.values(node.cases)) walkRefs(Array.isArray(ref) ? ref : [ref], facts, seenInline)
      if (node.default !== undefined) walkRefs(Array.isArray(node.default) ? node.default : [node.default], facts, seenInline)
      break
    default:
      break
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

export interface CapabilitySource {
  spec: FlowSpec
  agents: Record<string, AgentConfig>
  subflows?: readonly CapabilitySource[]
}

export function buildCapabilityManifest(
  spec: FlowSpec,
  agents: Record<string, AgentConfig>,
  subflows: readonly CapabilitySource[] = [],
): CapabilityManifest {
  const facts: NodeFacts = { codeNodes: 0, hostCommands: [], sandboxedCommands: [] }
  const seenInline = new Set<FlowNode>()
  for (const node of Object.values(spec.nodes)) walkNode(node, facts, seenInline)

  const agentList = Object.values(agents).map(agent => ({
    flow: spec.name,
    id: agent.id,
    model: `${agent.model.provider}/${agent.model.model}`,
    sandbox: agent.sandbox ?? 'default' as const,
    ...(agent.allowTools === undefined ? {} : { allowTools: [...agent.allowTools] }),
    ...(agent.denyTools === undefined ? {} : { denyTools: [...agent.denyTools] }),
    ...(agent.workspaceWriteRoots === undefined ? {} : { writeRoots: [...agent.workspaceWriteRoots] }),
    toolPlugins: agent.tools?.length ?? 0,
    skills: agent.skills?.length ?? 0,
  }))
  const allowNames = unique(agentList.flatMap(agent => agent.allowTools ?? []))
  const unrestricted = agentList.some(agent => agent.allowTools === undefined)
  const web = unrestricted || allowNames.includes('web_search') || allowNames.includes('web_fetch')
  const models = unique(agentList.map(agent => agent.model))

  const own: CapabilityManifest = {
    version: 1,
    flow: spec.name,
    approval: spec.capabilities?.approval ?? 'auto',
    agents: agentList,
    models,
    commands: {
      host: unique(facts.hostCommands),
      sandboxed: unique(facts.sandboxedCommands),
    },
    codeNodes: facts.codeNodes,
    tools: {
      unrestricted,
      names: allowNames,
      plugins: agentList.reduce((sum, agent) => sum + agent.toolPlugins, 0),
      skills: agentList.reduce((sum, agent) => sum + agent.skills, 0),
    },
    network: { modelApi: agentList.length > 0, web },
    writes: {
      sharedWorkspaces: spec.sharedWorkspace === undefined ? [] : [spec.sharedWorkspace],
      outputs: [...(spec.outputs ?? [])],
      agentRoots: unique(agentList.flatMap(agent => agent.writeRoots ?? [])),
    },
    limits: {
      ...(spec.defaults?.runTimeoutMs === undefined ? {} : { runTimeoutMs: spec.defaults.runTimeoutMs }),
      ...(spec.defaults?.maxTokens === undefined ? {} : { maxTokens: spec.defaults.maxTokens }),
    },
    ...(spec.capabilities === undefined ? {} : { declaration: spec.capabilities }),
  }

  if (subflows.length === 0) return own
  const children = subflows.map(child => buildCapabilityManifest(child.spec, child.agents, child.subflows))
  return {
    ...own,
    agents: [...own.agents, ...children.flatMap(child => child.agents)],
    models: unique([...own.models, ...children.flatMap(child => child.models)]),
    commands: {
      host: unique([...own.commands.host, ...children.flatMap(child => child.commands.host)]),
      sandboxed: unique([...own.commands.sandboxed, ...children.flatMap(child => child.commands.sandboxed)]),
    },
    codeNodes: own.codeNodes + children.reduce((sum, child) => sum + child.codeNodes, 0),
    tools: {
      unrestricted: own.tools.unrestricted || children.some(child => child.tools.unrestricted),
      names: unique([...own.tools.names, ...children.flatMap(child => child.tools.names)]),
      plugins: own.tools.plugins + children.reduce((sum, child) => sum + child.tools.plugins, 0),
      skills: own.tools.skills + children.reduce((sum, child) => sum + child.tools.skills, 0),
    },
    network: {
      modelApi: own.network.modelApi || children.some(child => child.network.modelApi),
      web: own.network.web || children.some(child => child.network.web),
    },
    writes: {
      sharedWorkspaces: unique([
        ...own.writes.sharedWorkspaces,
        ...children.flatMap(child => child.writes.sharedWorkspaces),
      ]),
      outputs: unique([...own.writes.outputs, ...children.flatMap(child => child.writes.outputs)]),
      agentRoots: unique([...own.writes.agentRoots, ...children.flatMap(child => child.writes.agentRoots)]),
    },
    subflows: children,
  }
}

/**
 * Resolve the effective approval decision from a manifest (including
 * aggregated subflows). Only engine-owned privilege triggers automatic
 * approval: host-trusted commands and code nodes. Sandboxed commands, model
 * calls, agent tools and filesystem writes are governed elsewhere.
 */
export function resolveTaskApproval(
  manifest: Pick<CapabilityManifest, 'approval' | 'commands' | 'codeNodes'>,
): 'task' | 'none' {
  if (manifest.approval === 'task') return 'task'
  if (manifest.approval === 'none') return 'none'
  return manifest.commands.host.length > 0 || manifest.codeNodes > 0 ? 'task' : 'none'
}

export function capabilityManifestHash(manifest: CapabilityManifest): string {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
}

export function capabilitySummary(manifest: CapabilityManifest): string {
  const host = manifest.commands.host.length
  const sandboxed = manifest.commands.sandboxed.length
  const list = (values: readonly string[], max = 4): string => {
    if (values.length === 0) return ''
    const shown = values.slice(0, max).join(', ')
    return values.length > max ? `${shown}, …` : shown
  }
  const commandText = host + sandboxed === 0
    ? 'no command nodes'
    : `${host + sandboxed} command node(s) (${host} host${host === 0 ? '' : `: ${list(manifest.commands.host)}`}, ${sandboxed} sandboxed)`
  const modelText = manifest.models.length === 0 ? 'no model calls' : manifest.models.join(', ')
  const writeText = manifest.writes.sharedWorkspaces.length === 0
    ? 'per-agent workspaces'
    : `shared workspace(s) ${list(manifest.writes.sharedWorkspaces)}`
  const subflowText = (manifest.subflows?.length ?? 0) === 0
    ? ''
    : `; ${manifest.subflows!.length} direct subflow(s)`
  return [
    `flow "${manifest.flow}"`,
    `${manifest.agents.length} agent(s)`,
    `models: ${modelText}`,
    commandText,
    `${manifest.codeNodes} code node(s)`,
    writeText,
    manifest.network.web ? 'web tools enabled' : 'no web tools declared',
  ].join('; ') + subflowText
}

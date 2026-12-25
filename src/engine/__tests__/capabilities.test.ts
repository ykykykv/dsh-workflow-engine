import { describe, expect, it } from 'vitest'
import { buildCapabilityManifest, capabilityManifestHash, capabilitySummary, resolveTaskApproval } from '../capabilities.ts'
import type { AgentConfig, FlowSpec } from '../../types.ts'

const agents: Record<string, AgentConfig> = {
  researcher: {
    id: 'researcher',
    persona: 'p',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
    allowTools: ['read', 'web_search'],
    workspaceWriteRoots: ['research/'],
    tools: ['/tmp/tool.mjs'],
    skills: ['/tmp/skill'],
  },
  coder: {
    id: 'coder',
    persona: 'p',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'session',
  },
}

const spec: FlowSpec = {
  name: 'capability-demo',
  state: { projectDir: { type: 'string', required: true } },
  sharedWorkspace: '{state.projectDir}',
  outputs: ['{state.projectDir}/paper.md'],
  defaults: { runTimeoutMs: 3_600_000, maxTokens: 1000 },
  entry: 'main',
  nodes: {
    main: {
      kind: 'sequence',
      nodes: [
        { kind: 'agent', agent: 'researcher', task: 'research' },
        { kind: 'agent', agent: 'coder', task: 'code' },
        { kind: 'command', run: 'python', args: ['solve.py'] },
        { kind: 'command', run: 'node', args: ['check.js'], sandbox: 'read-only' },
        { kind: 'code', run: 'return {}' },
      ],
    },
  },
  capabilities: { approval: 'task', models: ['deepseek-official/deepseek-v4-flash'] },
}

describe('capability manifest', () => {
  it('derives agents, tools, commands, code, network and write scopes', () => {
    const manifest = buildCapabilityManifest(spec, agents)
    expect(manifest.flow).toBe('capability-demo')
    expect(manifest.approval).toBe('task')
    expect(manifest.agents).toHaveLength(2)
    expect(manifest.models).toEqual(['deepseek-official/deepseek-v4-flash'])
    expect(manifest.commands).toEqual({ host: ['python'], sandboxed: ['node'] })
    expect(manifest.codeNodes).toBe(1)
    expect(manifest.tools).toEqual({
      unrestricted: true,
      names: ['read', 'web_search'],
      plugins: 1,
      skills: 1,
    })
    expect(manifest.network).toEqual({ modelApi: true, web: true })
    expect(manifest.writes.sharedWorkspaces).toEqual(['{state.projectDir}'])
    expect(manifest.writes.outputs).toEqual(['{state.projectDir}/paper.md'])
    expect(manifest.writes.agentRoots).toEqual(['research/'])
    expect(manifest.limits).toEqual({ runTimeoutMs: 3_600_000, maxTokens: 1000 })
    expect(manifest.declaration).toEqual(spec.capabilities)
  })

  it('has a stable hash and a readable approval summary', () => {
    const manifest = buildCapabilityManifest(spec, agents)
    const again = buildCapabilityManifest(spec, agents)
    expect(capabilityManifestHash(manifest)).toBe(capabilityManifestHash(again))
    const summary = capabilitySummary(manifest)
    expect(summary).toContain('2 agent(s)')
    expect(summary).toContain('2 command node(s)')
    expect(summary).toContain('1 code node(s)')
    expect(summary).toContain('web tools enabled')
  })

  it('aggregates statically reachable subflow capabilities', () => {
    const child: FlowSpec = {
      name: 'child-flow',
      state: {},
      entry: 'main',
      nodes: {
        main: {
          kind: 'sequence',
          nodes: [
            { kind: 'command', run: 'python', sandbox: 'workspace-write' },
            { kind: 'code', run: 'return {}' },
          ],
        },
      },
    }
    const manifest = buildCapabilityManifest(spec, agents, [{ spec: child, agents }])
    expect(manifest.subflows).toHaveLength(1)
    expect(manifest.agents.filter(agent => agent.flow === 'child-flow')).toHaveLength(2)
    expect(manifest.codeNodes).toBe(2)
    expect(manifest.commands.sandboxed).toContain('python')
    expect(manifest.models).toEqual(['deepseek-official/deepseek-v4-flash'])
  })

  it('defaults approval to auto and resolves engine-level privilege', () => {
    const plain: FlowSpec = {
      name: 'plain',
      state: {},
      entry: 'main',
      nodes: {
        main: { kind: 'agent', agent: 'researcher', task: 'x' },
      },
    }
    const plainManifest = buildCapabilityManifest(plain, agents)
    expect(plainManifest.approval).toBe('auto')
    expect(resolveTaskApproval(plainManifest)).toBe('none')

    expect(resolveTaskApproval({
      ...plainManifest,
      commands: { host: ['pwsh'], sandboxed: [] },
    })).toBe('task')
    expect(resolveTaskApproval({
      ...plainManifest,
      commands: { host: [], sandboxed: ['python'] },
    })).toBe('none')
    expect(resolveTaskApproval({ ...plainManifest, codeNodes: 1 })).toBe('task')
    expect(resolveTaskApproval({ ...plainManifest, approval: 'task' })).toBe('task')
    expect(resolveTaskApproval({
      ...plainManifest,
      approval: 'none',
      commands: { host: ['pwsh'], sandboxed: [] },
    })).toBe('none')

    const child: FlowSpec = {
      ...plain,
      name: 'child-code',
      nodes: { main: { kind: 'code', run: 'return {}' } },
    }
    const aggregated = buildCapabilityManifest(plain, agents, [{ spec: child, agents }])
    expect(aggregated.approval).toBe('auto')
    expect(resolveTaskApproval(aggregated)).toBe('task')
  })
})

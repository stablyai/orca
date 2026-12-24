import { describe, expect, it } from 'vitest'
import { resolveProjectConfig } from './project-config-resolution'

describe('resolveProjectConfig', () => {
  it('merges 4-tier layers with sparse per-name overrides and tracks provenance', () => {
    const resolved = resolveProjectConfig({
      builtIn: {
        agentDefaults: { agent: 'claude', permissionMode: 'default' },
        mcpServers: {
          github: { enabled: true, url: 'https://mcp.github.example' },
          linear: { enabled: true, url: 'https://mcp.linear.example' }
        },
        disabledSkills: { legacy: true }
      },
      orcaYaml: {
        agentCwd: 'repo-a',
        instructionsPath: 'AGENTS.md',
        secretDeclarations: [{ name: 'DATABASE_URL', required: true, stage: 'runtime' }]
      },
      hostDefaults: {
        agentDefaults: { model: 'claude-fable-5-2' },
        mcpServers: {
          sentry: { enabled: true, url: 'https://mcp.sentry.example' }
        },
        disabledSkills: { noisy: true }
      },
      projectOverride: {
        agentCwd: 'repo-b',
        agentDefaults: { permissionMode: 'acceptEdits' },
        mcpServers: {
          linear: false,
          custom: { enabled: true, url: 'https://mcp.custom.example', envVarNames: ['CUSTOM_KEY'] }
        },
        disabledSkills: { legacy: false },
        secretDeclarations: [{ name: 'CUSTOM_KEY', stage: 'both' }]
      }
    })

    expect(resolved.effective.agentDefaults).toEqual({
      agent: 'claude',
      model: 'claude-fable-5-2',
      permissionMode: 'acceptEdits'
    })
    expect(resolved.sources.agentDefaults).toEqual({
      agent: 'default',
      model: 'host',
      permissionMode: 'project'
    })

    // Sparse MCP merge preserves untouched host/default servers while applying project toggle & addition.
    expect(resolved.effective.mcpServers).toEqual({
      github: { enabled: true, url: 'https://mcp.github.example' },
      linear: { enabled: false, url: 'https://mcp.linear.example' },
      sentry: { enabled: true, url: 'https://mcp.sentry.example' },
      custom: { enabled: true, url: 'https://mcp.custom.example', envVarNames: ['CUSTOM_KEY'] }
    })
    expect(resolved.sources.mcpServers).toEqual({
      github: 'default',
      linear: 'project',
      sentry: 'host',
      custom: 'project'
    })

    expect(resolved.effective.disabledSkills).toEqual({ legacy: false, noisy: true })
    expect(resolved.sources.disabledSkills).toEqual({ legacy: 'project', noisy: 'host' })

    expect(resolved.effective.agentCwd).toBe('repo-b')
    expect(resolved.sources.agentCwd).toBe('project')

    expect(resolved.effective.instructionsPath).toBe('AGENTS.md')
    expect(resolved.sources.instructionsPath).toBe('orca.yaml')

    expect(resolved.effective.secretDeclarations).toEqual([
      { name: 'DATABASE_URL', required: true, stage: 'runtime' },
      { name: 'CUSTOM_KEY', stage: 'both' }
    ])
    expect(resolved.sources.secretDeclarations).toEqual({
      DATABASE_URL: 'orca.yaml',
      CUSTOM_KEY: 'project'
    })
  })

  it('treats an empty-string agentCwd override as an explicit clear', () => {
    const resolved = resolveProjectConfig({
      orcaYaml: { agentCwd: 'repo-a' },
      projectOverride: { agentCwd: '' }
    })
    expect(resolved.effective.agentCwd).toBeUndefined()
    expect(resolved.sources.agentCwd).toBeUndefined()
  })
})

import { parseDocument, isScalar, visit } from 'yaml'
import { boundPipelineDiagnostics } from './pipeline-diagnostics'
import { bytesToHex } from '../hashing/orca-hook-content-hash'
import { sha256 } from '../hashing/sha256'
import {
  isOrcaYamlTextWithinLimit,
  MAX_ORCA_YAML_ALIAS_COUNT
} from '../workspace-setup/orca-yaml-file-limit'
import { isOrcaYamlConversionWithinLimit } from '../workspace-setup/orca-yaml-merge-expansion'
import {
  getAgentSessionOptionLaunchCatalog,
  findCatalogModel
} from '../agent-session/options/agent-session-option-catalog'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import {
  pipelineSchema,
  pipelineId,
  type PipelineDefinition,
  type PipelineDiagnostic,
  type PipelineValidation
} from './pipeline-schema'

function diagnosticPath(path: readonly PropertyKey[]): string {
  return (
    path.reduce<string>(
      (result, key) =>
        typeof key === 'number'
          ? `${result}[${key}]`
          : `${result}${result ? '.' : ''}${String(key)}`,
      ''
    ) || '$'
  )
}

function scanPromptTemplates(prompt: string): { tokens: string[]; unmatchedDelimiter: boolean } {
  const tokens: string[] = []
  let tokenStart: number | null = null
  let unmatchedDelimiter = false
  for (let offset = 0; offset < prompt.length; offset++) {
    if (tokenStart === null && prompt[offset] === '{' && prompt[offset + 1] === '{') {
      tokenStart = offset + 2
      offset++
    } else if (prompt[offset] === '}' && prompt[offset + 1] === '}') {
      if (tokenStart === null) {
        unmatchedDelimiter = true
      } else {
        tokens.push(prompt.slice(tokenStart, offset).trim())
        tokenStart = null
      }
      offset++
    }
  }
  return { tokens, unmatchedDelimiter: unmatchedDelimiter || tokenStart !== null }
}

function validateReferences(pipeline: PipelineDefinition): PipelineDiagnostic[] {
  const diagnostics: PipelineDiagnostic[] = []
  const add = (path: string, message: string) => {
    if (diagnostics.length < 33) {
      diagnostics.push({ path, message })
    }
  }
  const stages = new Map(pipeline.stages.map((stage) => [stage.id, stage]))
  const seen = new Set<string>()
  const active = new Set<string>()
  const visited = new Set<string>()
  const dependenciesByStage = new Map<string, ReadonlySet<string>>()
  function isDependency(stageId: string, dependencyId: string): boolean {
    if (stageId === dependencyId) {
      return false
    }
    let dependencies = dependenciesByStage.get(stageId)
    if (!dependencies) {
      const pending = [...(stages.get(stageId)?.needs ?? [])]
      const checked = new Set<string>()
      while (pending.length) {
        const id = pending.pop()!
        if (!checked.has(id)) {
          checked.add(id)
          pending.push(...(stages.get(id)?.needs ?? []))
        }
      }
      dependencies = checked
      dependenciesByStage.set(stageId, dependencies)
    }
    return dependencies.has(dependencyId)
  }
  function visit(id: string): boolean {
    if (active.has(id)) {
      return false
    }
    if (visited.has(id)) {
      return true
    }
    active.add(id)
    for (const dependency of stages.get(id)?.needs ?? []) {
      if (!visit(dependency)) {
        return false
      }
    }
    active.delete(id)
    visited.add(id)
    return true
  }
  pipeline.stages.forEach((stage, index) => {
    const path = `stages[${index}]`
    if (seen.has(stage.id)) {
      add(`${path}.id`, `Duplicate stage id: ${stage.id}`)
    }
    seen.add(stage.id)
    stage.needs.forEach((id, depIndex) => {
      if (!stages.has(id)) {
        add(`${path}.needs[${depIndex}]`, `Unknown stage: ${id}`)
      }
    })
    if (!visit(stage.id)) {
      add(`${path}.needs`, 'Stage dependencies contain a cycle')
      active.clear()
    }
    if (stage.onFailure) {
      if (stages.get(stage.onFailure.fixWith)?.type !== 'agent') {
        add(`${path}.onFailure.fixWith`, 'fixWith must refer to an agent stage')
      }
      stage.onFailure.rerun?.forEach((id, rerunIndex) => {
        if (!stages.has(id)) {
          add(`${path}.onFailure.rerun[${rerunIndex}]`, `Unknown stage: ${id}`)
        }
      })
    }
    if (stage.type === 'agent') {
      if (isTuiAgent(stage.agent)) {
        const catalog = getAgentSessionOptionLaunchCatalog(stage.agent)
        const options =
          (catalog && findCatalogModel(catalog, stage.model))?.options ??
          catalog?.unknownModelOptions ??
          []
        const effort = options.find((option) => option.id === 'effort')
        if (
          !effort ||
          effort.kind.type !== 'select' ||
          !effort.kind.choices.some((choice) => choice.value === stage.effort)
        ) {
          add(
            `${path}.effort`,
            `Effort ${stage.effort} is not supported for ${stage.agent}/${stage.model}`
          )
        }
      }
      const { tokens, unmatchedDelimiter } = scanPromptTemplates(stage.prompt)
      if (unmatchedDelimiter) {
        add(`${path}.prompt`, 'Unmatched template delimiter')
      }
      for (const token of tokens) {
        const input = /^inputs\.([a-zA-Z][a-zA-Z0-9_-]*)$/.exec(token)
        const result = /^stages\.([a-zA-Z][a-zA-Z0-9_-]*)\.result$/.exec(token)
        if (
          input
            ? !Object.hasOwn(pipeline.inputs ?? {}, input[1])
            : result
              ? !isDependency(stage.id, result[1])
              : true
        ) {
          add(
            `${path}.prompt`,
            `Template must refer to a declared input or a dependency result: ${token}`
          )
        }
      }
    }
    if (stage.type === 'gate') {
      stage.auto.forEach((expression, expressionIndex) => {
        const exprPath = `${path}.auto[${expressionIndex}]`
        const exit = /^stages\.([a-zA-Z][a-zA-Z0-9_-]*)\.exitCode(?:\s*(?:==|!=)\s*-?\d+)?$/.exec(
          expression
        )
        if (exit) {
          if (stages.get(exit[1])?.type !== 'command' || !isDependency(stage.id, exit[1])) {
            add(exprPath, 'exitCode must refer to a dependency command stage')
          }
        } else if (
          !/^review\.maxSeverity\s*<\s*(?:low|medium|high|critical)$/.test(expression) &&
          !/^spend\.usd\s*<\s*(?:\d+(?:\.\d+)?|limits\.maxSpendUsd)$/.test(expression)
        ) {
          add(exprPath, 'Unsupported gate expression')
        } else if (
          expression.includes('limits.maxSpendUsd') &&
          pipeline.limits?.maxSpendUsd === undefined
        ) {
          add(exprPath, 'limits.maxSpendUsd is required by this expression')
        }
      })
    }
  })
  pipeline.triggers?.forEach((trigger, index) => {
    if (trigger !== 'manual' && !stages.has(trigger.startAt)) {
      add(`triggers[${index}].startAt`, `Unknown stage: ${trigger.startAt}`)
    }
  })
  return boundPipelineDiagnostics(diagnostics)
}

export function validatePipeline(content: string): PipelineValidation {
  const invalid = (path: string, message: string): PipelineValidation => ({
    valid: false,
    diagnostics: boundPipelineDiagnostics([{ path, message }])
  })
  if (!isOrcaYamlTextWithinLimit(content)) {
    return invalid('$', 'Pipeline exceeds orca.yaml file limits (256 KiB)')
  }
  let value: unknown
  try {
    const document = parseDocument(content, { merge: true, uniqueKeys: true })
    if (document.errors.length) {
      return invalid('$', document.errors[0].message)
    }
    if (!isOrcaYamlConversionWithinLimit(document)) {
      return invalid('$', 'YAML conversion budget exceeded')
    }
    visit(document, {
      Map(_key, node) {
        for (const pair of node.items) {
          if (
            !isScalar(pair.key) ||
            (typeof pair.key.value !== 'string' &&
              !(typeof pair.key.value === 'symbol' && pair.key.value.description === '<<'))
          ) {
            throw new Error('Pipeline mapping keys must be strings')
          }
        }
      }
    })
    value = document.toJS({ maxAliasCount: MAX_ORCA_YAML_ALIAS_COUNT })
  } catch (error) {
    return invalid('$', error instanceof Error ? error.message : 'Invalid YAML')
  }
  if (
    value &&
    typeof value === 'object' &&
    'inputs' in value &&
    value.inputs &&
    typeof value.inputs === 'object'
  ) {
    for (const key of Object.keys(value.inputs)) {
      if (!pipelineId.safeParse(key).success) {
        return invalid(`inputs.${key}`, 'Invalid input id')
      }
    }
  }
  if (
    value &&
    typeof value === 'object' &&
    'version' in value &&
    typeof value.version === 'number' &&
    value.version > 1
  ) {
    return invalid('version', `Pipeline version ${value.version} is newer than supported version 1`)
  }
  const parsed = pipelineSchema.safeParse(value)
  if (!parsed.success) {
    return {
      valid: false,
      diagnostics: boundPipelineDiagnostics(
        parsed.error.issues.slice(0, 33).flatMap((issue) =>
          issue.code === 'unrecognized_keys'
            ? issue.keys.map((key) => ({
                path: diagnosticPath([...issue.path, key]),
                message: 'Unknown key'
              }))
            : [{ path: diagnosticPath(issue.path), message: issue.message }]
        )
      )
    }
  }
  const diagnostics = validateReferences(parsed.data)
  return diagnostics.length
    ? { valid: false, diagnostics }
    : {
        valid: true,
        pipeline: parsed.data,
        hash: bytesToHex(sha256(new TextEncoder().encode(content))),
        diagnostics: []
      }
}

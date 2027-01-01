import {
  generationArgumentText,
  generationOptionTokens,
  type GenerationArgument
} from './generation-argument'
import {
  textGenerationFailure,
  type TextGenerationFailureFields
} from '../../../text-generation/text-generation-failure-copy'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import { planAgentBinary } from '../../../agent-launch/startup/agent-command-plan'
import { withStartupUpdatePromptSuppressionEnv } from '../../../agent-launch/startup/agent-startup-update-prompt'

import {
  getCommitMessageAgentSpec,
  getCommitMessageModel,
  isCustomAgentId,
  type ClaudeGenerationArgOptions
} from './commit-message-agent-spec'
import { planCustomCommand, type CommandTemplateBackslash } from './commit-message-prompt'
import {
  KIMI_VALUE_OPTIONS,
  findRecipeOption,
  insertAdditionalAgentArgs,
  planAdditionalAgentArgs,
  compactRecipeOptions
} from './commit-message-generation-options'
import {
  taskPolicyRecipeArgs,
  codexRecipeConfigArgs,
  applySingletonOptionOverrides
} from './commit-message-recipe-options'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import {
  isDirectOpenCodeGenerationCommand,
  openCodeGenerationLauncherBoundary,
  mergeOpenCodeGenerationArgs
} from './opencode-generation-command'
import { buildAntigravityGenerationInput } from '../../../text-generation/output/antigravity-generation-stream'

// Share pure request/prompt-to-spawn validation and argv planning between local main and SSH JSON-RPC generators.

export type CommitMessagePlanInput = {
  agentId: TuiAgent | 'custom'
  /** Default POSIX escapes; use literal backslashes only for known native-Windows execution, where they separate paths (#11375). */
  backslash?: CommandTemplateBackslash
  model: string
  /** Let the CLI use its own configured default model instead of passing Orca's fallback `--model`. */
  omitDefaultModel?: boolean
  thinkingLevel?: string
  /** `thinkingLevel` is Orca's own default, so `omitDefaultModel` drops it too; a picked effort stays. */
  usesOrcaDefaultEffort?: boolean
  customAgentCommand?: string
  agentCommandOverride?: string
  agentArgs?: string
  toolFree?: boolean
  systemPrompt?: string
}

export type CommitMessagePlan<Argument = string> = {
  binary: string
  args: Argument[]
  /** Non-null when the prompt should be piped via stdin. */
  stdinPayload: string | null
  /** Execution-host-owned prompt attachment, materialized only when starting the process. */
  promptFile?: { content: string; argIndex: number }
  /** Task-owned UTF-8 policy artifacts, materialized on the execution host. */
  taskFiles?: { name: string; content: string; argIndex?: number; interpolateDirectory?: boolean }[]
  policyProbeArgs?: string[]
  /** True when the run carries zero workspace/tool authority (e.g. dictation cleanup). */
  toolFree?: boolean
  /** Human-readable label used in error prefixes (e.g. "Claude failed: ..."). */
  label: string
  /** Leading command assignments, applied on the execution host. */
  env?: Record<string, string>
  outputFormat?: 'opencode-json' | 'antigravity-stream-json' | 'kimi-stream-json'
  /** Resolved native-task inputs; the receiving execution runtime owns the server. */
  openCodeTask?: { prefixArgs: string[]; runArgs: string[] }
}

type CommitMessagePlanResult =
  | { ok: true; plan: CommitMessagePlan; localArgs: GenerationArgument[] }
  | ({ ok: false } & TextGenerationFailureFields)

const DEFAULT_SINGLETON_OPTIONS: readonly (readonly string[])[] = [['--model']]

export function planCommitMessageGeneration(
  input: CommitMessagePlanInput,
  prompt: string,
  options: ClaudeGenerationArgOptions = {}
): CommitMessagePlanResult {
  if (isCustomAgentId(input.agentId)) {
    const command = input.customAgentCommand?.trim() ?? ''
    if (!command) {
      return { ok: false, ...textGenerationFailure('planCustomCommandEmpty') }
    }
    const planned = planCustomCommand(command, prompt, input.backslash)
    if (!planned.ok) {
      return { ok: false, error: planned.error }
    }
    const agentArgs = planAdditionalAgentArgs(input.agentArgs, input.backslash)
    if (!agentArgs.ok) {
      return agentArgs
    }
    const localArgs = insertAdditionalAgentArgs({
      baseArgs: planned.localArgs,
      agentArgs: agentArgs.args,
      promptDelivery: planned.stdinPayload === null ? 'argv' : 'stdin',
      prompt: planned.trailingPrompt
    })
    return {
      ok: true,
      localArgs,
      plan: {
        binary: planned.binary,
        args: localArgs.map(generationArgumentText),
        stdinPayload: planned.stdinPayload,
        label: planned.binary,
        ...(planned.env ? { env: planned.env } : {})
      }
    }
  }

  const spec = getCommitMessageAgentSpec(input.agentId)
  if (!spec) {
    return { ok: false, ...textGenerationFailure('planAgentUnsupported', { agent: input.agentId }) }
  }
  const model = getCommitMessageModel(input.agentId, input.model)
  if (!model) {
    return {
      ok: false,
      ...textGenerationFailure('planModelUnavailable', { model: input.model, label: spec.label })
    }
  }
  if (input.thinkingLevel) {
    if (!model.thinkingLevels && spec.modelSource !== 'dynamic') {
      return {
        ok: false,
        ...textGenerationFailure('planModelWithoutThinking', { model: model.label })
      }
    }
    // Levels guessed from an unlisted model's ID cannot rule out one the CLI itself reported.
    if (
      spec.models.includes(model) &&
      model.thinkingLevels &&
      !model.thinkingLevels.some((l) => l.id === input.thinkingLevel)
    ) {
      return {
        ok: false,
        ...textGenerationFailure('planThinkingLevelInvalid', {
          level: input.thinkingLevel,
          model: model.label
        })
      }
    }
  }

  const argvPrompt =
    spec.promptDelivery === 'file'
      ? '@{prompt-file}'
      : spec.promptDelivery === 'argv'
        ? { value: prompt, literal: true as const }
        : ''
  const agentArgs = planAdditionalAgentArgs(input.agentArgs, input.backslash)
  if (!agentArgs.ok) {
    return agentArgs
  }
  const command = planAgentBinary(spec.binary, input.agentCommandOverride, input.backslash)
  if (!command.ok) {
    return { ok: false, error: command.error }
  }
  const prefixArgs = taskPolicyRecipeArgs(input.agentId, command.prefixArgs, {
    toolFree: input.toolFree,
    isPrefix: true,
    binary: command.binary
  })
  const recipeArgs = taskPolicyRecipeArgs(input.agentId, agentArgs.args, {
    toolFree: input.toolFree
  })
  const baseArgs = spec.buildArgs({
    ...options,
    prompt: argvPrompt,
    model: input.omitDefaultModel ? '' : input.model,
    thinkingLevel:
      input.omitDefaultModel && input.usesOrcaDefaultEffort ? undefined : input.thinkingLevel,
    toolFree: input.toolFree,
    systemPrompt: input.systemPrompt,
    userArgs: [...prefixArgs, ...recipeArgs]
  })
  // Replace singleton values rather than stack them: yargs arrays crash CLIs such as OpenCode model.split.
  const merged = applySingletonOptionOverrides({
    generatedArgs: baseArgs,
    prefixArgs,
    recipeArgs,
    singletonOptions: spec.singletonOptions ?? DEFAULT_SINGLETON_OPTIONS,
    valueOptions: input.agentId === 'kimi' ? KIMI_VALUE_OPTIONS : []
  })
  const args =
    input.agentId === 'kimi'
      ? [...merged.generatedArgs, ...merged.recipeArgs]
      : insertAdditionalAgentArgs({
          baseArgs: merged.generatedArgs,
          agentArgs: merged.recipeArgs,
          promptDelivery: spec.promptDelivery,
          prompt: argvPrompt,
          builtIn: true
        })
  const generationArgs = mergeOpenCodeGenerationArgs(
    input.agentId,
    command.binary,
    merged.prefixArgs.map(generationArgumentText),
    args
  )
  const formatOption =
    input.agentId === 'opencode' || input.agentId === 'opencode2'
      ? findOptionOccurrence(generationOptionTokens(generationArgs), ['--format'], true)
      : null
  const kimiFormatOption =
    input.agentId === 'kimi'
      ? findRecipeOption(generationArgs, ['--output-format'], KIMI_VALUE_OPTIONS)
      : null
  const directOpenCode = isDirectOpenCodeGenerationCommand(
    command.binary,
    merged.prefixArgs.map(generationArgumentText)
  )
  const launcherBoundary = openCodeGenerationLauncherBoundary(
    command.binary,
    merged.nativePrefixArgs.map(generationArgumentText)
  )
  const nativePrefixArgs =
    launcherBoundary === null
      ? merged.nativePrefixArgs
      : merged.nativePrefixArgs.slice(0, launcherBoundary)
  const nativeRunOptions =
    launcherBoundary === null
      ? merged.nativePrefixOptions
      : [...merged.nativePrefixOptions, ...merged.nativePrefixArgs.slice(launcherBoundary)]
  const systemPromptArgIndex =
    input.agentId === 'claude' && input.systemPrompt
      ? generationArgs.findIndex((arg) => generationArgumentText(arg) === '{system-prompt-file}')
      : -1
  const env = withStartupUpdatePromptSuppressionEnv(input.agentId, command.env)
  return {
    ok: true,
    localArgs: generationArgs,
    plan: {
      binary: command.binary,
      args: generationArgs.map(generationArgumentText),
      stdinPayload:
        input.agentId === 'antigravity'
          ? buildAntigravityGenerationInput(prompt)
          : spec.promptDelivery === 'stdin'
            ? prompt
            : null,
      ...(spec.promptDelivery === 'file'
        ? {
            promptFile: {
              content: prompt,
              argIndex: merged.prefixArgs.length + merged.generatedArgs.length - 1
            }
          }
        : {}),
      ...(systemPromptArgIndex !== -1 && input.systemPrompt
        ? {
            taskFiles: [
              {
                name: 'system-prompt.txt',
                content: input.systemPrompt,
                argIndex: systemPromptArgIndex
              }
            ]
          }
        : {}),
      label: spec.label,
      ...(input.agentId === 'codex'
        ? {
            policyProbeArgs: [
              ...compactRecipeOptions(merged.prefixArgs.map(generationArgumentText), [
                '--model',
                '-m'
              ]),
              ...codexRecipeConfigArgs(merged.recipeArgs.map(generationArgumentText))
            ]
          }
        : {}),
      ...(input.agentId === 'antigravity'
        ? { policyProbeArgs: merged.prefixArgs.map(generationArgumentText) }
        : {}),
      ...(input.toolFree ? { toolFree: true } : {}),
      ...(input.agentId === 'opencode' || input.agentId === 'opencode2'
        ? {
            openCodeTask: {
              prefixArgs: directOpenCode ? [] : nativePrefixArgs.map(generationArgumentText),
              runArgs: directOpenCode
                ? generationArgs.slice(1).map(generationArgumentText)
                : [
                    ...nativeRunOptions.map(generationArgumentText),
                    ...args.slice(1).map(generationArgumentText)
                  ]
            }
          }
        : {}),
      ...(formatOption?.value === 'json' ? { outputFormat: 'opencode-json' as const } : {}),
      ...(kimiFormatOption?.value === 'stream-json'
        ? { outputFormat: 'kimi-stream-json' as const }
        : {}),
      ...(input.agentId === 'antigravity'
        ? { outputFormat: 'antigravity-stream-json' as const }
        : {}),
      ...(env ? { env } : {})
    }
  }
}

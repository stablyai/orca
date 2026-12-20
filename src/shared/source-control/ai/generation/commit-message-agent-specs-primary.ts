import {
  claudeBackgroundArgs,
  claudeTextGenerationToolArgs
} from '../../../text-generation/launch/claude-background-run-isolation'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import type {
  CommitMessageAgentSpec,
  CommitMessageModel,
  ThinkingLevel
} from './commit-message-agent-spec'
import {
  CLAUDE_MODEL_LIST_ARGS,
  CLAUDE_MODEL_LIST_STDIN
} from '../../../agent-session/options/model-catalog/claude-model-list-probe'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'

function hasCodexConfigKey(userArgs: readonly string[] | undefined, key: string): boolean {
  if (!userArgs?.length) {
    return false
  }
  let cursor = 0
  let match = findOptionOccurrence(userArgs, ['-c', '--config'], true, [], cursor)
  while (match) {
    const separator = match.value?.indexOf('=') ?? -1
    if (separator > 0 && match.value?.slice(0, separator).trim() === key) {
      return true
    }
    cursor = match.index + match.consumed
    match = findOptionOccurrence(userArgs, ['-c', '--config'], true, [], cursor)
  }
  return false
}

type PrimaryAgentSpecDeps = {
  CLAUDE_THINKING_LEVELS: ThinkingLevel[]
  OPENAI_THINKING_LEVELS: ThinkingLevel[]
  parseClaudeModels: (stdout: string) => CommitMessageModel[]
  parseLineModels: (stdout: string) => CommitMessageModel[]
  parsePiModels: (stdout: string) => CommitMessageModel[]
  withOpenAiThinking: (
    id: string
  ) => Pick<CommitMessageModel, 'thinkingLevels' | 'defaultThinkingLevel'>
}

export function buildPrimaryCommitMessageAgentSpecs({
  CLAUDE_THINKING_LEVELS,
  OPENAI_THINKING_LEVELS,
  parseClaudeModels,
  parseLineModels,
  parsePiModels,
  withOpenAiThinking
}: PrimaryAgentSpecDeps): Partial<Record<TuiAgent, CommitMessageAgentSpec>> {
  return {
    claude: {
      id: 'claude',
      modelFlag: [{ aliases: ['--model'] }],
      effortFlag: [{ aliases: ['--effort'] }],
      label: 'Claude',
      binary: 'claude',
      // Claude -p accepts large prompts on stdin when no positional prompt is supplied.
      promptDelivery: 'stdin',
      buildArgs: ({
        model,
        thinkingLevel,
        strictMcp,
        legacyToolPolicy,
        omitSessionPersistence,
        toolFree,
        systemPrompt,
        userArgs
      }) => [
        '-p',
        ...(omitSessionPersistence ? [] : ['--no-session-persistence']),
        '--output-format',
        'text',
        '--model',
        model,
        ...(systemPrompt ? ['--system-prompt-file', '{system-prompt-file}'] : []),
        ...claudeTextGenerationToolArgs({ strictMcp, legacyToolPolicy, toolFree }),
        ...(thinkingLevel ? ['--effort', thinkingLevel] : []),
        ...claudeBackgroundArgs(strictMcp, userArgs)
      ],
      singletonOptions: [['--model']],
      modelSource: 'dynamic',
      // list_models reads the picker without a listing subcommand; older CLIs exit 0 with control errors, retaining fallback models.
      modelDiscovery: {
        binary: 'claude',
        args: [...CLAUDE_MODEL_LIST_ARGS],
        stdinPayload: CLAUDE_MODEL_LIST_STDIN,
        parse: parseClaudeModels
      },
      models: [
        {
          // Use provider/account aliases; Bedrock/Vertex may reject hardcoded version IDs.
          id: 'haiku',
          label: 'Haiku',
          // No default level: dictation cleanup starts on Haiku, so only a picked level is sent.
          thinkingLevels: CLAUDE_THINKING_LEVELS
        },
        {
          id: 'sonnet',
          label: 'Sonnet',
          thinkingLevels: CLAUDE_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'opus',
          label: 'Opus',
          thinkingLevels: CLAUDE_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        }
      ],
      defaultModelId: 'sonnet'
    },
    codex: {
      id: 'codex',
      modelFlag: [
        { aliases: ['--model', '-m'] },
        { aliases: ['-c', '--config'], configKey: 'model' }
      ],
      effortFlag: [{ aliases: ['-c', '--config'], configKey: 'model_reasoning_effort' }],
      label: 'Codex',
      binary: 'codex',
      // codex exec reads stdin without prompt argv, avoiding Windows/SSH/POSIX size limits for staged diffs.
      promptDelivery: 'stdin',
      buildArgs: ({ model, thinkingLevel, userArgs }) => [
        'exec',
        // Text generation needs no persisted session or workspace writes; use ephemeral read-only mode.
        '--ephemeral',
        '--skip-git-repo-check',
        '-s',
        'read-only',
        // The default sentinel lets codex exec inherit the execution host's ~/.codex/config.toml model.
        ...(model && model !== 'default' && !hasCodexConfigKey(userArgs, 'model')
          ? ['--model', model]
          : []),
        ...(thinkingLevel && !hasCodexConfigKey(userArgs, 'model_reasoning_effort')
          ? ['-c', `model_reasoning_effort=${thinkingLevel}`]
          : [])
      ],
      // `-c` is intentionally absent: Codex accepts repeated overrides.
      singletonOptions: [['--model', '-m']],
      modelSource: 'dynamic',
      modelDiscovery: { binary: 'codex', listing: 'codex-app-server' },
      // Config default inherits ~/.codex/config.toml; explicit rows match the official picker’s descending version order.
      models: [
        {
          id: 'default',
          label: 'Config default',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.6-terra',
          label: 'GPT-5.6 Terra',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.5',
          label: 'GPT-5.5',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.4',
          label: 'GPT-5.4',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.4-mini',
          label: 'GPT-5.4 Mini',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.3-codex',
          label: 'GPT-5.3 Codex',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          // Spark accepts reasoning effort (default medium); unsupported-model refusals concern account tier, not effort.
          id: 'gpt-5.3-codex-spark',
          label: 'GPT-5.3 Codex Spark',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        },
        {
          id: 'gpt-5.2',
          label: 'GPT-5.2',
          thinkingLevels: OPENAI_THINKING_LEVELS,
          defaultThinkingLevel: 'low'
        }
      ],
      defaultModelId: 'gpt-5.6-terra'
    },
    opencode: {
      id: 'opencode',
      modelFlag: [{ aliases: ['--model', '-m'] }],
      effortFlag: [{ aliases: ['--variant'] }],
      label: 'OpenCode',
      binary: 'opencode',
      // OpenCode stdin avoids cross-platform argv limits for large staged diffs.
      promptDelivery: 'stdin',
      buildArgs: ({ model, thinkingLevel }) => [
        'run',
        ...(model && model !== 'default' ? ['--model', model] : []),
        '--agent',
        'build',
        '--format',
        'json',
        ...(thinkingLevel ? ['--variant', thinkingLevel] : [])
      ],
      singletonOptions: [['--model', '-m'], ['--agent'], ['--format'], ['--variant']],
      modelSource: 'dynamic',
      modelDiscovery: { binary: 'opencode', args: ['models'], parse: parseLineModels },
      models: [
        { id: 'default', label: 'Config default' },
        {
          id: 'opencode/gpt-5.4-mini',
          label: 'OpenCode GPT 5.4 Mini',
          ...withOpenAiThinking('gpt-5.4-mini')
        }
      ],
      defaultModelId: 'default'
    },
    opencode2: {
      id: 'opencode2',
      modelFlag: [{ aliases: ['--model', '-m'] }],
      effortFlag: [{ aliases: ['--model', '-m'], modelVariant: true }],
      label: 'OpenCode 2',
      binary: 'opencode2',
      promptDelivery: 'stdin',
      buildArgs: ({ model, thinkingLevel }) => [
        'run',
        ...(model && model !== 'default'
          ? ['--model', thinkingLevel ? `${model}#${thinkingLevel}` : model]
          : []),
        '--agent',
        'build',
        '--format',
        'json'
      ],
      singletonOptions: [['--model', '-m'], ['--agent'], ['--format']],
      modelSource: 'dynamic',
      modelDiscovery: { binary: 'opencode2', args: ['models'], parse: parseLineModels },
      models: [
        { id: 'default', label: 'Config default' },
        {
          id: 'opencode/gpt-5.4-mini',
          label: 'OpenCode GPT 5.4 Mini',
          ...withOpenAiThinking('gpt-5.4-mini')
        }
      ],
      defaultModelId: 'default'
    },
    pi: {
      id: 'pi',
      modelFlag: [{ aliases: ['--model'] }],
      effortFlag: [{ aliases: ['--thinking'] }],
      label: 'Pi',
      binary: 'pi',
      promptDelivery: 'stdin',
      buildArgs: ({ model, thinkingLevel }) => [
        '--print',
        '--no-session',
        '--no-tools',
        '--no-skills',
        '--no-context-files',
        '--mode',
        'text',
        ...(model && model !== 'default' ? ['--model', model] : []),
        ...(thinkingLevel ? ['--thinking', thinkingLevel] : [])
      ],
      modelSource: 'dynamic',
      modelDiscovery: { binary: 'pi', args: ['--list-models'], parse: parsePiModels },
      models: [
        {
          // Let Pi choose its configured provider instead of forcing Copilot credentials during automation.
          id: 'default',
          label: 'Config default'
        }
      ],
      defaultModelId: 'default'
    }
  }
}

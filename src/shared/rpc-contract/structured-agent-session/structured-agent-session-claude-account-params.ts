import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionsParams } from './structured-agent-session-params'
import { ClaudeAccountBindingParams } from './structured-agent-session-claude-account-binding-params'

// Why a method of its own: the chat's account is the host's record field, never a provider option,
// so setting it never reaches the running agent; the next start launches on it.
// Null returns the chat to its project's, group's or the selected account.
export const SetClaudeAccountParams = lazyZodSchema(() =>
  OptionsParams.extend({ account: ClaudeAccountBindingParams.nullable() }).strict()
)

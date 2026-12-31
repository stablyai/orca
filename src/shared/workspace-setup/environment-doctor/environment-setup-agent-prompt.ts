import { redactProviderTokens } from '../../observability/redactor'
import { redactEphemeralVmRecipeDiagnosticText } from '../../remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { ellipsizeCodeUnits, sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export type EnvironmentSetupFailureContext = {
  /** The step that failed, in the words the user saw (for example "Provision VM"). */
  step: string
  error: string
  log?: string
}

const MAX_LOG_LINES = 40
const MAX_LOG_CHARS = 4_000
const MAX_ERROR_CHARS = 500
// Recipe ids are orca.yaml keys; anything else would break the inline code span.
const SAFE_RECIPE_ID = /^[A-Za-z0-9._-]{1,128}$/
// Unquoted secrets common in provisioning output; the shared redactor covers URLs and JSON fields.
const BEARER_TOKEN = /\b(authorization\s*:\s*(?:bearer|token|basic)\s+)\S+/gi
// `api-key:` with nothing after it is an unset key; the next line can name another secret.
const SECRET_NAME = String.raw`[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|API-KEY(?=[A-Z0-9_]*[^\S\r\n]*[=:][^\S\r\n]*\S)|ACCESS_KEY)[A-Z0-9_]*\s*[=:]`
// A Bearer value stops short of a word that names the next secret, so that one is matched too.
const SECRET_ASSIGNMENT = new RegExp(
  String.raw`\b(${SECRET_NAME}\s*)("[^"]*"|'[^']*'|-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$)|bearer[^\S\r\n]+(?!\S*?\b${SECRET_NAME})\S+|\S+)`,
  'gi'
)

/** The agent loads the guide through the CLI, so the skill does not have to be installed first. */
export function buildEnvironmentSetupAgentPrompt(args: {
  recipeId?: string
  failure?: EnvironmentSetupFailureContext
}): string {
  const recipeDoctor =
    args.recipeId && SAFE_RECIPE_ID.test(args.recipeId)
      ? `\`orca vm recipe doctor ${args.recipeId} --json\``
      : '`orca vm recipe doctor <recipe-id> --json`'
  const lines = [
    'Use the orca-per-workspace-env skill to make this repo run in a per-workspace environment. If the skill is not installed, load it with `orca skills get orca-per-workspace-env`.',
    '',
    'Goal: write or repair `environmentRecipes` and `scripts.setup` in orca.yaml, plus any scripts they call.',
    `- Run ${recipeDoctor} and fix every failing check.`,
    '- Inside the environment, run `orca vm env doctor --run-setup --json` and fix what fails: missing CLIs, agent sign-in, Git access, the setup script, disk space.',
    '- Re-run both doctors after each fix until no check fails, and resolve or explain every warning.',
    '- Follow the skill: ask before any paid or interactive step, and never write a secret into a file or commit.',
    '- Work on a new branch. Finish with a commit and open a pull request that explains what changed.'
  ]
  if (args.failure) {
    lines.push(
      '',
      `The last attempt failed at "${oneLine(args.failure.step)}": ${oneLine(args.failure.error)}`
    )
    const tail = logTail(args.failure.log)
    if (tail) {
      lines.push('Last output:', '```', tail, '```')
    }
  }
  return lines.join('\n')
}

function logTail(log: string | undefined): string {
  if (!log?.trim()) {
    return ''
  }
  // Redact before cutting: a cut inside a URL would hide its scheme from the redactor.
  const tail = redact(log.trimEnd()).split(/\r?\n/).slice(-MAX_LOG_LINES).join('\n')
  return sliceTailAtCodeUnitLimit(tail, MAX_LOG_CHARS)
}

/** Inline text stays one bounded, redacted line so it cannot pose as prompt structure. */
function oneLine(text: string): string {
  const flat = redact(text).replace(/\s+/g, ' ').trim()
  return ellipsizeCodeUnits(flat, MAX_ERROR_CHARS)
}

function redact(text: string): string {
  // A fence inside the log would close ours and let log text read as instructions.
  // Assignments go before provider tokens, whose Bearer pattern would swallow the next secret's name.
  return redactProviderTokens(
    redactEphemeralVmRecipeDiagnosticText(text)
      .replace(BEARER_TOKEN, '$1[redacted]')
      .replace(SECRET_ASSIGNMENT, '$1[redacted]')
  ).replace(/```/g, "'''")
}

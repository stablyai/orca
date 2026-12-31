import { AUTH_SCHEME, isCredentialName } from './credential-assignment-redaction'
import { redactProviderTokens, redactString } from './redactor'

// One shell word: bare text, `$NAME`, `${NAME}` or closed quotes. Whatever else lets a shell read
// past a space (`$(`, `${NAME:-a b}`, a backtick, an escape, an operator) fails the match.
const EXPANSION = String.raw`\$(?=\w)|\$\{\w+\}`
const QUOTED = String.raw`"(?:[^"\x60$\\]|${EXPANSION})*"|'[^']*'`
const SHELL_WORD = String.raw`(?:[^\s"'\x60$\\;&|<>()]|${EXPANSION}|${QUOTED})+`
const ENV_WORD = String.raw`([A-Z_][A-Z0-9_]*)=${SHELL_WORD}`
const ENV_PREFIX = new RegExp(String.raw`^[ \t]*(?:${ENV_WORD}[ \t]+)+(?=\S)`)
const ENV_WORDS = new RegExp(ENV_WORD, 'g')
// The command after the prefix is shown, and the old result hid it, so it must be plain: words,
// `--flag=value`, `& | ; >` and the markers of an earlier pass, as in `[redacted:env-value]`.
// Quotes, `$`, `<`, any other `=` or a second line could carry a value.
const FLAG = String.raw`(?<![^ \t&|;>])--(?:[\w-]|\[[\w:-]+\])+=`
const MARKER = String.raw`\[[\w:-]+(?: [\w:-]+)*\]`
const PLAIN_COMMAND = new RegExp(String.raw`^(?:${FLAG}|[\w./:@%+,~ \t&|;>-]|${MARKER})+$`)
// redactString leaves a short value after a credential flag (`--token abc`) and curl's
// `-u user:pass` readable, for the sake of prose. The old result hid them, so they keep it.
const FLAG_THEN_VALUE = /(?<![^ \t&|;>])--(?!no-|with-)([a-z][\w-]*)[ \t]+[^\s&|;>-]/gi
// Also `-uuser:pass`, a bundle (`-sSu`) and `--user=`. Not docker's `1000:1000`, and not a marker,
// which holds a colon too.
const USER_PASSWORD =
  /(?<![^ \t&|;>])(?:-[A-Za-z]{0,8}u[ \t]*|--user(?:[ \t]+|=))(?!\d+:\d+(?![^ \t&|;>]))[^\s:[&|;>]*:/
// `AUTHORIZATION=Basic dXNlcjpwYXNz` is one value in text that is not a command.
const AUTH_SCHEME_VALUE = new RegExp(String.raw`=${AUTH_SCHEME}[ \t]`, 'i')

function namesCredential(prefix: string, rest: string): boolean {
  return (
    AUTH_SCHEME_VALUE.test(prefix) ||
    USER_PASSWORD.test(rest) ||
    [...rest.matchAll(FLAG_THEN_VALUE)].some(([, name = '']) => isCredentialName(name))
  )
}

/**
 * redactString for text that is a shell command. Its .env rule takes the rest of the line after a
 * leading `NAME=` as the value, so `PORT=3001 npm run dev` would keep no command. Here each leading
 * `NAME=value` word loses its value and the command after them is redacted on its own. Only a
 * plain command is read this way; any other gets the redactString result.
 */
export function redactCommandLine(command: string): string {
  const prefix = ENV_PREFIX.exec(command)?.[0]
  if (!prefix) {
    return redactString(command)
  }
  const rest = command.slice(prefix.length)
  // A key or a Bearer value that crosses the split is one secret, whatever a shell would run.
  if (
    !PLAIN_COMMAND.test(rest.trimEnd()) ||
    namesCredential(prefix, rest) ||
    redactProviderTokens(command) !== redactProviderTokens(prefix) + redactProviderTokens(rest)
  ) {
    return redactString(command)
  }
  return prefix.replace(ENV_WORDS, '$1=[redacted:env-value]') + redactString(rest)
}

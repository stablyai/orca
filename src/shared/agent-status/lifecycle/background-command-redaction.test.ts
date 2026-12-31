import { describe, expect, it } from 'vitest'
import { readClaudeBackgroundAgentTasks } from '../../agent-hook-listener/providers/claude/background-tasks/claude-background-task-inventory'
import { childWorkBackgroundCommands } from './agent-background-wait'

const GITHUB_TOKEN = `ghp_${'a'.repeat(36)}`
const FINE_GRAINED_TOKEN = `github_pat_${'b'.repeat(22)}_${'c'.repeat(59)}`
const SECRET_COMMANDS = [
  'curl -H "Authorization: Bearer sekret123" https://api.example.com',
  'deploy --token=sekret123',
  'API_KEY=sekret123 node server.js',
  `git clone https://${GITHUB_TOKEN}@github.com/org/repo`,
  `gh auth login --with-token <<< ${FINE_GRAINED_TOKEN}`
]

// Both producers feed a status row's backgroundCommands, which worker status, the CLI and the DB show.
describe('background command redaction', () => {
  it('redacts credentials in Claude background shells and chat child work, keeping plain commands', () => {
    const claudeCommand = (command: string): string | undefined =>
      readClaudeBackgroundAgentTasks({
        background_tasks: [{ id: 'b1', type: 'local_bash', status: 'running', command }]
      }).runningNonAgentTasks[0]?.command
    const chatCommand = (input: string): string | undefined =>
      childWorkBackgroundCommands([
        {
          kind: 'command',
          state: 'working',
          membership: 'live',
          operation: { toolName: 'Bash', input, basis: 'open', observedAt: 0 }
        }
      ])?.[0]

    for (const read of [claudeCommand, chatCommand]) {
      for (const secret of SECRET_COMMANDS) {
        const shown = read(secret)
        expect(shown).toContain('[redacted')
        expect(shown).not.toContain('sekret123')
        expect(shown).not.toContain(GITHUB_TOKEN)
        expect(shown).not.toContain(FINE_GRAINED_TOKEN.slice(11))
      }
      expect(read('npm run dev')).toBe('npm run dev')
      expect(read('API_KEY=sekret123 PORT=3001 npm run dev')).toBe(
        'API_KEY=[redacted:env-value] PORT=[redacted:env-value] npm run dev'
      )
      expect(read('PORT=3001 npm run dev --host=0.0.0.0 > dev.log 2>&1 &')).toBe(
        'PORT=[redacted:env-value] npm run dev --host=0.0.0.0 > dev.log 2>&1 &'
      )
      // The wait mail redacts the stored command again and must still name it.
      const stored = 'PORT=[redacted:env-value] deploy --token=[redacted:labeled-kv]'
      expect(read('PORT=3001 deploy --token=sekret123')).toBe(stored)
      expect(read(stored)).toBe(stored)
      const marked = 'PORT=[redacted:env-value] curl -u [redacted:github-token] example.com'
      expect(read(`PORT=3001 curl -u ${GITHUB_TOKEN} example.com`)).toBe(marked)
      expect(read(marked)).toBe(marked)
      // A value a shell reads past the first space, a token that crosses it, or a command that is
      // not plain words and could carry another value, stays whole.
      for (const whole of [
        'KEY=${KEY:-correct horse} deploy',
        'KEY="$(cat "key file")" deploy',
        'KEY=`cat key` deploy',
        'KEY=correct\\ horse deploy',
        "KEY=$'it\\'s horse' deploy",
        'KEY=correct;horse deploy',
        'KEY= horse',
        'KEY="a\\" horse" deploy',
        "KEY='correct horse deploy",
        'KEY=1 key=horse deploy',
        'KEY=1 deploy && KEY2=horse run',
        'KEY=1 env "KEY2"=horse run',
        'KEY=1 read pw <<< horse',
        'KEY=1 echo ${KEY2:=horse}',
        'KEY=1 deploy -p=horse',
        'KEY=1 deploy --token horse',
        'KEY=1 curl -sSu me:horse example.com',
        'AUTH=Bearer sekret123 deploy',
        'AUTH=Basic dXNlcjpwYXNz'
      ]) {
        expect(read(whole)).toBe(`${whole.slice(0, whole.indexOf('='))}=[redacted:env-value]`)
      }
    }
    // A Claude task's description shown in place of its command is prose and stays hidden whole.
    expect(
      readClaudeBackgroundAgentTasks({
        background_tasks: [
          { id: 'b1', type: 'local_bash', status: 'running', description: 'KEY=1 see the notes' }
        ]
      }).runningNonAgentTasks[0]?.command
    ).toBe('KEY=[redacted:env-value]')
    // Codex and ACP shells carry the command as the child's description.
    expect(
      childWorkBackgroundCommands([
        {
          kind: 'command',
          state: 'working',
          membership: 'live',
          description: 'PORT=3001 npm start'
        }
      ])
    ).toEqual(['PORT=[redacted:env-value] npm start'])
  })
})

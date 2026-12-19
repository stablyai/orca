import { describe, expect, it } from 'vitest'
import {
  nativeChatRowRunsPullRequestCreate,
  nativeChatTurnOpenedPullRequests,
  pullRequestsOpenedBy
} from './native-chat-opened-pull-requests'

const PR_URL = 'https://github.com/stablyai/orca/pull/42'
const EXISTING_PR_URL = 'https://github.com/stablyai/orca/pull/12'
const OPENED_PR = [
  {
    provider: 'github',
    url: PR_URL,
    slug: { owner: 'stablyai', repo: 'orca', host: 'github.com' },
    number: 42
  }
]

describe('pullRequestsOpenedBy', () => {
  it.each([
    [
      'a create chained on a heredoc declaration line',
      "cat <<'EOF' > body.md && gh pr create --body-file body.md\nFixes #12\nEOF"
    ],
    ['a create after a <<< here-string', 'cat <<<EOF\ngh pr create --fill'],
    ['a create after a quoted <<EOF', 'git commit -m "fix <<EOF handling"\ngh pr create --fill'],
    ['a create after a commented <<EOF', '# document <<EOF syntax\ngh pr create --fill'],
    [
      'a create after a CRLF-terminated heredoc',
      "cat <<'EOF' > body.md\r\nFixes #12\r\nEOF\r\ngh pr create --body-file body.md"
    ],
    [
      'a create whose quoted $(cat <<EOF) body has an odd quote and names gh pr list',
      `gh pr create --title "Fix" --body "$(cat <<'EOF'\n## Summary\n- Supports 6" screens\n- Reads gh pr list output\nEOF\n)"`
    ],
    [
      "a create whose quoted $(cat <<'PR-BODY') body has an odd quote and names gh pr list",
      `gh pr create --title "Fix" --body "$(cat <<'PR-BODY'\n- Supports 6" screens\n- Reads gh pr list output\nPR-BODY\n)"`
    ],
    [
      'a create whose quoted $(cat <<\\EOF) body has an odd quote and names gh pr list',
      `gh pr create --title "Fix" --body "$(cat <<\\EOF\n- Supports 6" screens\n- Reads gh pr list output\nEOF\n)"`
    ],
    [
      'a create after a hyphenated heredoc',
      'cat <<PR-BODY > body.md\nReads gh pr list\nPR-BODY\ngh pr create --body-file body.md'
    ],
    [
      'a create chained on a double-quoted hyphenated heredoc declaration line',
      'cat <<"PR-BODY" > body.md && gh pr create --body-file body.md\nReads gh pr list\nPR-BODY'
    ],
    [
      'a create chained on a tab-stripped hyphenated heredoc declaration line',
      "cat <<-'END-OF-BODY' > body.md && gh pr create --body-file body.md\n\tReads gh pr list\n\tEND-OF-BODY"
    ],
    [
      'a create after arithmetic (( 1 << $n )), $((1 << $n)) and $[1 << $n] shifts',
      'n=2\n(( mask = 1 << $n ))\nmask=$((1 << $n))\nmask=$[1 << $n]\ngh pr create --fill'
    ],
    [
      'a create after a heredoc opened inside backticks',
      'notes=`cat <<EOF`\nReads gh pr list\nEOF\ngh pr create --fill'
    ],
    ['a create split after gh by a line continuation', 'gh \\\n  pr create --fill'],
    ['a create split before create by a line continuation', 'gh pr \\\n  create --fill'],
    ['a create with a line continuation inside the gh word', 'g\\\nh pr create --fill']
  ])('detects %s', (_name, script) => {
    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual(OPENED_PR)
  })

  it('detects a GitLab MR create split by a line continuation', () => {
    const url = 'https://gitlab.com/acme/orca/-/merge_requests/19'

    expect(pullRequestsOpenedBy('glab \\\n  mr create --fill', url)).toEqual([
      {
        provider: 'gitlab',
        url,
        slug: { host: 'gitlab.com', path: 'acme/orca' },
        number: 19
      }
    ])
  })

  it.each([
    ["cat <<'EOF'", 'EOF'],
    ["cat <<'PR-BODY'", 'PR-BODY'],
    ['cat <<\\EOF', 'EOF']
  ])('still ignores create commands inside a %s heredoc body', (declaration, delimiter) => {
    const script = [`${declaration} > notes.md`, 'gh pr create --fill', delimiter].join('\n')

    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual([])
  })

  describe.each([
    [
      'arithmetic (( 1 << 2 )) and $((1 << 2)) shifts',
      'n=$((1 << 2))\n(( mask = 1 << 2 ))\ngh pr view 12 --json url -q .url\ngh pr create --fill',
      EXISTING_PR_URL
    ],
    [
      'a $(gh pr view 12) inside an unquoted heredoc',
      'cat <<EOF\n$(gh pr view 12 --json url -q .url)\nEOF\ngh pr create --fill',
      EXISTING_PR_URL
    ],
    [
      "a cat <<'EOF' printing a PR URL",
      `cat <<'EOF'\n${EXISTING_PR_URL}\nEOF\ngh pr create --fill`,
      EXISTING_PR_URL
    ],
    [
      'a gh pr view 12 after a heredoc containing an apostrophe',
      "cat > body.md <<'EOF'\nIt doesn't crash\nEOF\ngh pr view 12 && gh pr create --body-file body.md",
      EXISTING_PR_URL
    ],
    [
      'a create whose heredoc body mentions the opened PR number',
      "gh pr create --title 'Fix' --body-file - <<'EOF'\n## Summary\n- Verified 42 test cases\nEOF",
      ''
    ],
    [
      'a create whose quoted $(cat <<EOF) body has an odd quote and mentions the opened PR number',
      `gh pr create --title "Fix" --body "$(cat <<'EOF'\n- Supports 6" screens\n- Verified 42 test cases\nEOF\n)"`,
      ''
    ]
  ])('a script with %s', (_name, script, otherOutput) => {
    it('takes nothing when the create fails', () => {
      expect(pullRequestsOpenedBy(script, otherOutput)).toEqual([])
    })

    it('takes only the opened PR when the create succeeds', () => {
      const output = [otherOutput, PR_URL].filter(Boolean).join('\n')

      expect(pullRequestsOpenedBy(script, output)).toEqual(OPENED_PR)
    })
  })
})

describe('nativeChatTurnOpenedPullRequests latestChangeKey', () => {
  const changeKeyAfter = (command: string): string | undefined =>
    nativeChatTurnOpenedPullRequests(
      [
        {
          id: 'm1',
          role: 'assistant',
          timestamp: null,
          source: 'transcript',
          blocks: [
            { type: 'tool-call', name: 'Bash', input: { command } },
            { type: 'tool-result', output: '' }
          ]
        }
      ],
      ['t1']
    ).latestChangeKey

  it.each(['git -C /repo push origin HEAD', 'cd /repo && git --no-pager -C /repo push'])(
    'counts %s as a change',
    (command) => expect(changeKeyAfter(command)).toBe('m1:0')
  )

  it('ignores push as a word outside a git command', () => {
    expect(changeKeyAfter('push $(git status)')).toBeUndefined()
  })

  it('counts a line-continued gh pr create and ignores quoted gh pr create', () => {
    expect(changeKeyAfter('gh pr \\\n  create --fill')).toBe('m1:0')
    expect(changeKeyAfter('echo "gh pr create"')).toBeUndefined()
  })

  it('queues clipped output only for real create commands, including line-continued ones', () => {
    const clippedFor = (command: string): readonly string[] =>
      nativeChatTurnOpenedPullRequests(
        [
          {
            id: 'm1',
            role: 'assistant',
            timestamp: null,
            source: 'transcript',
            blocks: [
              { type: 'tool-call', name: 'Bash', input: { command } },
              { type: 'tool-result', output: '', fullOutputItemId: 'item-1' }
            ]
          }
        ],
        ['t1']
      ).clippedCreateOutputs

    expect(clippedFor('gh pr \\\n  create --fill')).toEqual(['item-1'])
    expect(clippedFor('echo "gh pr create"')).toEqual([])
  })
})

describe('nativeChatRowRunsPullRequestCreate', () => {
  const runsCreate = (command: string): boolean =>
    nativeChatRowRunsPullRequestCreate({
      id: 'm1',
      role: 'assistant',
      timestamp: null,
      source: 'transcript',
      blocks: [{ type: 'tool-call', name: 'Bash', input: { command } }]
    })

  it('detects line-continued gh pr create commands', () => {
    expect(runsCreate('gh pr \\\n  create --fill')).toBe(true)
    expect(runsCreate('glab \\\n  mr create --fill')).toBe(true)
  })

  it('ignores quoted gh pr create text', () => {
    expect(runsCreate('echo "gh pr create"')).toBe(false)
  })
})

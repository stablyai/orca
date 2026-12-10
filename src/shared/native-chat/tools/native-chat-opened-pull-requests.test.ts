import { describe, expect, it } from 'vitest'
import { pullRequestsOpenedBy } from './native-chat-opened-pull-requests'

const PR_URL = 'https://github.com/stablyai/orca/pull/42'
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
    ]
  ])('detects %s', (_name, script) => {
    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual(OPENED_PR)
  })

  it('still ignores create commands inside heredoc bodies', () => {
    const script = ["cat <<'EOF' > notes.md", 'gh pr create --fill', 'EOF'].join('\n')

    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual([])
  })
})

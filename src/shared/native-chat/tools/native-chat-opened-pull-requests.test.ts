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
  const oldUrl = 'https://github.com/stablyai/orca/pull/12'
  const duplicate = `a pull request for branch "feature" into branch "main" already exists:\r\n${oldUrl}`

  it('distinguishes a lookup before a duplicate from a successful create before a retry', () => {
    const output = `${oldUrl}\n${duplicate}`
    expect(
      pullRequestsOpenedBy('gh pr view --json url --jq .url; gh pr create --fill', output)
    ).toEqual([])
    expect(
      pullRequestsOpenedBy(
        'gh pr view --json url --jq .url; gh pr create; gh pr create',
        `${output}\n${duplicate}`
      )
    ).toEqual([])
    expect(
      pullRequestsOpenedBy('gh pr create; gh pr create', output).map((pr) => pr.number)
    ).toEqual([12])
  })

  it('ignores a saved diagnostic printed by a different command', () => {
    const script = `gh pr create --fill\ncat <<'EOF'\n${duplicate}\nEOF`
    expect(pullRequestsOpenedBy(script, `${PR_URL}\n${duplicate}`)).toEqual(OPENED_PR)
  })

  it('keeps a new PR when gh reports a different one already exists and prints its URL twice', () => {
    const output = [duplicate, oldUrl, PR_URL].join('\r\n')
    expect(
      pullRequestsOpenedBy(
        'gh pr create --fill || gh pr view --json url --jq .url; gh pr create --head other --fill',
        output
      )
    ).toEqual(OPENED_PR)
    expect(pullRequestsOpenedBy('gh pr create --fill; cat previous-links', output)).toEqual([])
  })

  it.each([
    ['a repository before pr', 'gh -R stablyai/orca pr create --fill'],
    ['a quoted repository before create', 'gh pr --repo="$(cat .repo)" create --fill'],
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
    ]
  ])('detects %s', (_name, script) => {
    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual(OPENED_PR)
  })

  it('ignores an existing URL printed beside a background create', () => {
    const script = `gh -R stablyai/orca pr create --fill & echo '${PR_URL}'`
    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual([])
  })

  it.each(['&&', '&'])('ignores a URL that a list after %s could have printed', (separator) => {
    const script = `gh pr create --fill ${separator} gh -R stablyai/orca pr list`
    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual([])
  })

  it.each([
    ["cat <<'EOF'", 'EOF'],
    ["cat <<'PR-BODY'", 'PR-BODY'],
    ['cat <<\\EOF', 'EOF']
  ])('still ignores create commands inside a %s heredoc body', (declaration, delimiter) => {
    const script = [`${declaration} > notes.md`, 'gh pr create --fill', delimiter].join('\n')

    expect(pullRequestsOpenedBy(script, PR_URL)).toEqual([])
  })
})

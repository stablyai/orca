import { describe, expect, it } from 'vitest'
import { parseBotToolPaste, parseMcpServersPaste } from './bot-tool-paste'
import { botToolNameFrom } from './bot-tools'

const paste = (text: string) => parseMcpServersPaste(text, 'darwin')

describe('parseMcpServersPaste', () => {
  it.each([
    `// Project tools
    { "mcpServers": { "docs": { "url": "https://example.com/mcp" } } }`,
    '/* Project tools */ "docs": { "url": "https://example.com/mcp" }'
  ])('reads JSONC with a leading comment: %s', (source) => {
    expect(paste(source)).toEqual([{ name: 'docs', url: 'https://example.com/mcp' }])
  })

  it('reads an mcpServers block with comments and trailing commas, skipping SSE', () => {
    expect(
      paste(`{
        // from the docs
        "mcpServers": {
          "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "t" } },
          "linear": { "type": "http", "url": "https://mcp.linear.app/mcp", "headers": { "X-Team": "a" } },
          "old": { "type": "sse", "url": "https://example.com/sse" },
        },
      }`)
    ).toEqual([
      {
        name: 'github',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_TOKEN: 't' }
      },
      { name: 'linear', url: 'https://mcp.linear.app/mcp', headers: { 'X-Team': 'a' } }
    ])
  })

  it("reads Cline's and Python clients' streamable HTTP entries as Cline's docs write them", () => {
    expect(
      paste(`{
        "mcpServers": {
          "linear": {
            "type": "streamableHttp",
            "url": "https://mcp.linear.app/mcp",
            "headers": { "X-Team": "a" },
            "disabled": false,
            "autoApprove": ["list_issues"],
            "timeout": 60
          },
          "docs": { "transport": "streamable_http", "url": "https://docs.example.com/mcp" }
        }
      }`)
    ).toEqual([
      { name: 'linear', url: 'https://mcp.linear.app/mcp', headers: { 'X-Team': 'a' } },
      { name: 'docs', url: 'https://docs.example.com/mcp' }
    ])
  })

  it('reads a copied entry fragment and a bare entry', () => {
    expect(paste('"my.server": { "httpUrl": "https://mcp.example.com/mcp" }')).toEqual([
      { name: 'my-server', url: 'https://mcp.example.com/mcp' }
    ])
    expect(paste('{ "command": "uvx", "args": ["mcp-server-fetch"] }')).toEqual([
      { name: 'fetch', command: 'uvx', args: ['mcp-server-fetch'] }
    ])
  })

  it('reads a copied JSONC entry ending in a line comment', () => {
    expect(paste('"docs": { "url": "https://docs.example.com/mcp" }, // internal docs')).toEqual([
      { name: 'docs', url: 'https://docs.example.com/mcp' }
    ])
  })

  it('reads claude mcp add lines as Claude saves them', () => {
    expect(
      paste(
        [
          '$ claude mcp add --transport http sentry https://mcp.sentry.dev/mcp -H "Authorization: Bearer abc"',
          'claude mcp add -s user -e API_KEY=1 B=2 airtable -- npx -y airtable-mcp-server',
          'claude mcp add-json weather \'{"type":"stdio","command":"/bin/weather","args":["--x"]}\'',
          'claude mcp add fs \\',
          '  npx @modelcontextprotocol/server-filesystem /tmp'
        ].join('\n')
      )
    ).toEqual([
      {
        name: 'sentry',
        url: 'https://mcp.sentry.dev/mcp',
        headers: { Authorization: 'Bearer abc' }
      },
      {
        name: 'airtable',
        command: 'npx',
        args: ['-y', 'airtable-mcp-server'],
        env: { API_KEY: '1', B: '2' }
      },
      { name: 'weather', command: '/bin/weather', args: ['--x'] },
      { name: 'fs', command: 'npx', args: ['@modelcontextprotocol/server-filesystem', '/tmp'] }
    ])
  })

  it('joins a trailing backslash only where a POSIX shell would continue the line', () => {
    const next = 'claude mcp add b node'
    expect(paste(`claude mcp add a node x\\\\\n${next}`)).toEqual([
      { name: 'a', command: 'node', args: ['x\\'] },
      { name: 'b', command: 'node', args: [] }
    ])
    expect(paste(`# note \\\n${next}`)).toEqual([{ name: 'b', command: 'node', args: [] }])
    expect(paste(`claude mcp add a node "x \\\ny"\n${next}`)).toEqual([
      { name: 'a', command: 'node', args: ['x y'] },
      { name: 'b', command: 'node', args: [] }
    ])
    expect(() => paste(`claude mcp add a node 'x\\\ny'\n${next}`)).toThrow('balanced quotes')
  })

  it('on Windows joins docs-style continuations, keeping a trailing path separator', () => {
    expect(parseMcpServersPaste(`claude mcp add fs \\\r\n  node C:\\srv`, 'win32')).toEqual([
      { name: 'fs', command: 'node', args: ['C:\\srv'] }
    ])
    expect(parseMcpServersPaste(`claude mcp add fs node pkg\\\r\n  --root C:\\x`, 'win32')).toEqual(
      [{ name: 'fs', command: 'node', args: ['pkg', '--root', 'C:\\x'] }]
    )
    expect(
      parseMcpServersPaste(`claude mcp add fs node C:\\srv\\\r\nclaude mcp add b node`, 'win32')
    ).toEqual([
      { name: 'fs', command: 'node', args: ['C:\\srv\\'] },
      { name: 'b', command: 'node', args: [] }
    ])
  })

  it('reads codex mcp add lines', () => {
    expect(
      paste(
        'codex mcp add docs --env TOKEN=x -- uvx docs-mcp --port 1\ncodex mcp add ctx --url https://mcp.context7.com/mcp'
      )
    ).toEqual([
      { name: 'docs', command: 'uvx', args: ['docs-mcp', '--port', '1'], env: { TOKEN: 'x' } },
      { name: 'ctx', url: 'https://mcp.context7.com/mcp' }
    ])
  })

  it('keeps the plain URL and command forms', () => {
    expect(paste('https://mcp.linear.app/mcp\nFOO=1 npx -y @scope/server-postgres')).toEqual([
      { name: 'linear', url: 'https://mcp.linear.app/mcp' },
      {
        name: 'postgres',
        command: 'npx',
        args: ['-y', '@scope/server-postgres'],
        env: { FOO: '1' }
      }
    ])
  })

  it('keeps two pasted servers whose made-up names match, and one copy of a repeated line', () => {
    expect(
      paste(
        [
          'npx -y mcp-remote https://mcp.linear.app/sse',
          'npx -y mcp-remote https://mcp.notion.com/sse',
          'npx -y mcp-remote https://mcp.notion.com/sse'
        ].join('\n')
      ).map((server) => [server.name, 'args' in server ? server.args.at(-1) : server.url])
    ).toEqual([
      ['remote', 'https://mcp.linear.app/sse'],
      ['remote-2', 'https://mcp.notion.com/sse']
    ])
  })

  it('keeps servers whose made-up names a later mcp add line chooses', () => {
    expect(
      paste(
        [
          'npx -y mcp-remote https://mcp.linear.app/sse',
          'npx -y mcp-remote https://mcp.notion.com/sse',
          'claude mcp add --transport http remote https://x.dev/mcp'
        ].join('\n')
      ).map((server) => [server.name, 'args' in server ? server.args.at(-1) : server.url])
    ).toEqual([
      ['remote-2', 'https://mcp.linear.app/sse'],
      ['remote-3', 'https://mcp.notion.com/sse'],
      ['remote', 'https://x.dev/mcp']
    ])
  })

  it('reads a quoted Windows executable as a command, not JSON', () => {
    expect(parseMcpServersPaste('"C:\\Program Files\\mcp\\server.exe" --stdio', 'win32')).toEqual([
      { name: 'tool', command: 'C:\\Program Files\\mcp\\server.exe', args: ['--stdio'] }
    ])
  })

  it('refuses what Orca cannot carry instead of guessing', () => {
    expect(() => paste('claude mcp add --transport sse linear https://mcp.linear.app/sse')).toThrow(
      /SSE/
    )
    expect(() =>
      paste('codex mcp add gh --url https://x.dev/mcp --bearer-token-env-var T')
    ).toThrow(/SSE/)
    expect(() => paste('{"mcpServers": {"a": {"type": "sse", "url": "https://x.dev"}}}')).toThrow(
      /no server/
    )
    expect(() =>
      paste('{"mcpServers": {"gh": {"url": "https://x.dev/mcp", "headers": {"A": "Bearer ${T}"}}}}')
    ).toThrow(/no server/)
    expect(() =>
      paste('claude mcp add --client-id abc --transport http x https://x.dev/mcp')
    ).toThrow(/OAuth/)
    expect(() =>
      paste(
        'claude mcp add --transport http gh https://x.dev/mcp -H "Authorization: Bearer $GITHUB_PAT"'
      )
    ).toThrow(/\$VARIABLES/)
    expect(() => paste('{"mcpServers": ')).toThrow(/doesn’t parse/)
    expect(() => paste('claude mcp add onlyname')).toThrow(/mcp add command/)
    expect(() => paste('claude mcp add srv https://x.dev/mcp -e')).toThrow(/mcp add command/)
    expect(() => paste('claude mcp add srv https://x.dev/mcp -H')).toThrow(/mcp add command/)
    expect(() => paste('claude mcp add-json srv \'{"command":"x"}\' -s')).toThrow(/mcp add command/)
    expect(() => paste("claude mcp add-json srv '[]'")).toThrow(/mcp add command/)
    expect(() => paste('codex mcp add gh --env TOKEN=1 --url https://x.dev/mcp')).toThrow(
      /mcp add command/
    )
    expect(() =>
      paste('claude mcp add --transport http gh https://x.dev/mcp -H "X-Note: it\'s $TOKEN"')
    ).toThrow(/\$VARIABLES/)
  })

  it('handles --env=FOO=bar, escaped dollar signs, and leading ! values in mcp-json', () => {
    expect(paste('claude mcp add --env=FOO=bar=1 srv -- npx server')).toEqual([
      { name: 'srv', command: 'npx', args: ['server'], env: { FOO: 'bar=1' } }
    ])
    expect(
      paste('claude mcp add --transport http gh https://x.dev/mcp -H "X-Key: \\$LITERAL"')
    ).toEqual([{ name: 'gh', url: 'https://x.dev/mcp', headers: { 'X-Key': '$LITERAL' } }])
    expect(
      paste(
        '{"mcpServers": {"bang": {"url": "https://x.dev/mcp", "headers": {"X-Pass": "!secret"}}}}'
      )
    ).toEqual([{ name: 'bang', url: 'https://x.dev/mcp', headers: { 'X-Pass': '!secret' } }])
  })

  it('handles --, OAuth flags, unknown flags, and empty inline values in mcp add commands', () => {
    expect(
      paste('claude mcp add-json -s user -- weather \'{"type":"stdio","command":"/bin/weather"}\'')
    ).toEqual([{ name: 'weather', command: '/bin/weather', args: [] }])
    expect(
      paste(
        'claude mcp add-json weather \'{"type":"stdio","command":"/bin/weather"}\' --scope=user'
      )
    ).toEqual([{ name: 'weather', command: '/bin/weather', args: [] }])
    expect(() =>
      paste('claude mcp add-json --unknown \'{"type":"stdio","command":"/bin/weather"}\'')
    ).toThrow(/mcp add command/)
    expect(() =>
      paste('claude mcp add-json --client-id abc srv \'{"type":"http","url":"https://x.dev/mcp"}\'')
    ).toThrow(/OAuth/)
    expect(() =>
      paste(
        'claude mcp add-json --callback-port=8080 srv \'{"type":"http","url":"https://x.dev/mcp"}\''
      )
    ).toThrow(/OAuth/)
    expect(() => paste('claude mcp add-json srv \'{"command":"x"}\' --scope=')).toThrow(
      /mcp add command/
    )
    expect(() => paste('claude mcp add --transport= sentry https://x.dev/mcp')).toThrow(
      /mcp add command/
    )
    expect(() => paste('claude mcp add --scope= sentry https://x.dev/mcp')).toThrow(
      /mcp add command/
    )
    expect(() => paste('codex mcp add gh --url=')).toThrow(/mcp add command/)
  })
})

describe('parseBotToolPaste', () => {
  it('refuses a start command that reads a shell variable instead of saving its name as the value', () => {
    for (const line of [
      'npx -y acme-mcp --api-key $ACME_API_KEY',
      'npx -y acme-mcp --root "$HOME/notes"',
      'ACME_API_KEY=$ACME_API_KEY npx -y acme-mcp'
    ]) {
      expect(() => parseBotToolPaste(line, 'darwin'), line).toThrow(/Shell expressions/)
    }
    // Why: Windows spawns shell-less too, so neither cmd nor PowerShell fills in `$KEY`.
    expect(() => parseBotToolPaste('npx -y acme-mcp --api-key $ACME_API_KEY', 'win32')).toThrow(
      /Shell expressions/
    )
    // A dollar sign the shell keeps as it is still reads.
    expect(parseBotToolPaste("npx -y acme-mcp --match 'v$TAG'", 'darwin')).toMatchObject({
      command: 'npx',
      args: ['-y', 'acme-mcp', '--match', 'v$TAG']
    })
    expect(parseBotToolPaste('npx -y acme-mcp --price 5$', 'darwin')).toMatchObject({
      command: 'npx',
      args: ['-y', 'acme-mcp', '--price', '5$']
    })
  })

  it('refuses an unquoted ~ in an argument or env value but keeps a quoted one and the command itself', () => {
    for (const line of [
      'node ~/tools/weather/index.js',
      'npx -y acme-mcp --root ~/notes',
      'NOTES_DIR=~/notes npx -y acme-mcp',
      'claude mcp add w -- node ~/tools/w.js',
      'claude mcp add w npx srv -- ~/data',
      'claude mcp add w -e K=~/x -- node a.js',
      'PATH=/usr/bin:~/bin node srv.js'
    ]) {
      expect(() => parseBotToolPaste(line, 'darwin'), line).toThrow(/shell expressions/i)
    }
    expect(() => parseBotToolPaste('node ~\\x.js', 'win32')).toThrow(/shell expressions/i)
    for (const line of [
      'npx semver -r ~1.2.3',
      'node srv.js root=~/x',
      'claude mcp add w -- node srv.js root=~/x',
      'claude mcp add w ~/bin/srv --flag',
      'claude mcp add --transport stdio w ~/bin/srv',
      'codex mcp add w -- ~/bin/srv'
    ]) {
      expect(() => parseBotToolPaste(line, 'darwin'), line).not.toThrow()
    }
    expect(parseBotToolPaste("node '~/x.js'", 'darwin')).toMatchObject({ args: ['~/x.js'] })
    expect(parseBotToolPaste('~/bin/srv --flag', 'darwin')).toMatchObject({
      command: '~/bin/srv',
      args: ['--flag']
    })
    expect(parseBotToolPaste('claude mcp add w -- ~/bin/srv', 'darwin')).toMatchObject({
      command: '~/bin/srv'
    })
    expect(parseBotToolPaste('claude mcp add w ~/bin/srv', 'darwin')).toMatchObject({
      command: '~/bin/srv'
    })
  })

  it('reads one mcp add line as the server it adds, not as a claude or codex command', () => {
    expect(
      parseBotToolPaste(
        'claude mcp add --transport http sentry https://mcp.sentry.dev/mcp -H "X-Team: a"',
        'darwin'
      )
    ).toEqual({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', headers: { 'X-Team': 'a' } })
    expect(parseBotToolPaste('codex mcp add docs \\\n  -- uvx docs-mcp', 'darwin')).toEqual({
      name: 'docs',
      command: 'uvx',
      args: ['docs-mcp']
    })
  })

  it('joins backslash-continued start commands while still rejecting multi-line pastes', () => {
    expect(parseBotToolPaste('FOO=1 npx -y \\\n  @scope/server-postgres', 'darwin')).toEqual({
      name: 'postgres',
      command: 'npx',
      args: ['-y', '@scope/server-postgres'],
      env: { FOO: '1' }
    })
    expect(parseBotToolPaste('npx -y \\\r\n  @scope/server-postgres', 'win32')).toEqual({
      name: 'postgres',
      command: 'npx',
      args: ['-y', '@scope/server-postgres']
    })
    expect(() =>
      parseBotToolPaste('npx -y @scope/server-postgres\nnpx -y @scope/server-github', 'darwin')
    ).toThrow('balanced quotes')
    expect(() =>
      parseBotToolPaste('npx -y @scope/server-postgres\rnpx -y @scope/server-github', 'darwin')
    ).toThrow('balanced quotes')
    expect(() =>
      parseBotToolPaste('claude mcp add a node x\rclaude mcp add b node y', 'darwin')
    ).toThrow('balanced quotes')
  })
})

describe('botToolNameFrom', () => {
  it("names a local script by its last meaningful path segment, never the user's folder", () => {
    expect(botToolNameFrom('node /Users/kit/tools/weather/dist/index.js')).toBe('weather')
    expect(botToolNameFrom('python3 /home/kit/notes-mcp/server.py')).toBe('notes')
    expect(botToolNameFrom('node C:\\Users\\kit\\jira-tool.js')).toBe('jira-tool')
    expect(botToolNameFrom('node /Users/kit/index.js')).toBe('tool')
  })
})

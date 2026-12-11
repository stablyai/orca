import { describe, expect, it } from 'vitest'
import {
  BotToolIcon,
  BotToolInputSchema,
  BotToolServerSchema,
  isBotToolIconName,
  isBotToolIconUrl
} from './bot-tools'
import { BotToolAdd } from './rpc-contract/bots-tools-params'

describe('BotToolIcon validation', () => {
  it.each(['calendar', 'map-pin', 'bar_chart_3', 'Notion', 'a', 'a'.repeat(64)])(
    'accepts valid icon name %s',
    (icon) => {
      expect(isBotToolIconName(icon)).toBe(true)
      expect(isBotToolIconUrl(icon)).toBe(false)
      expect(BotToolIcon.parse(icon)).toBe(icon)
    }
  )

  it.each([
    'https://cdn.example.com/icon.png',
    'https://cdn.example.com/@org/logo.svg?v=2',
    `https://cdn.example.com/${'a'.repeat(2020)}`
  ])('accepts valid HTTPS icon URL %s', (icon) => {
    expect(isBotToolIconUrl(icon)).toBe(true)
    expect(isBotToolIconName(icon)).toBe(false)
    expect(BotToolIcon.parse(icon)).toBe(icon)
  })

  it('trims surrounding whitespace on valid icons', () => {
    expect(BotToolIcon.parse('  calendar  ')).toBe('calendar')
    expect(BotToolIcon.parse('  https://cdn.example.com/icon.png  ')).toBe(
      'https://cdn.example.com/icon.png'
    )
  })

  it.each([
    ['http URL', 'http://cdn.example.com/icon.png'],
    ['javascript URL', 'javascript:alert(1)'],
    ['data URL', 'data:image/svg+xml,<svg/>'],
    ['file URL', 'file:///etc/passwd'],
    ['vbscript URL', 'vbscript:msgbox(1)'],
    ['embedded user:pass', 'https://user:pass@cdn.example.com/icon.png'],
    ['embedded user', 'https://token@cdn.example.com/icon.png'],
    ['embedded colon', 'https://:@cdn.example.com/icon.png'],
    ['tab before user:pass authority', 'https://\t/user:pass@cdn.example.com/icon.png'],
    ['CR before user:pass authority', 'https://\r/user:pass@cdn.example.com/icon.png'],
    ['LF before user:pass authority', 'https://\n/user:pass@cdn.example.com/icon.png'],
    ['leading tab on URL', '\thttps://cdn.example.com/icon.png'],
    ['tab in icon name', 'cal\tendar'],
    ['ASCII control char in name', '\x1fcalendar'],
    ['DEL control char in URL', 'https://cdn.example.com/icon.png\x7f'],
    ['null byte in URL', 'https://cdn.example.com/icon.png\0'],
    ['newline in URL', 'https://cdn.example.com/icon.png\n'],
    ['carriage return in name', 'cal\rendar'],
    ['malformed URL', 'https://'],
    ['scheme without slashes', 'https:cdn.example.com/icon.png'],
    ['path traversal', '../calendar'],
    ['leading dash', '-calendar'],
    ['spaces in name', 'my icon'],
    ['too long name', 'a'.repeat(65)],
    ['too long URL', `https://cdn.example.com/${'a'.repeat(2040)}`],
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects %s', (_label, icon) => {
    expect(isBotToolIconUrl(icon)).toBe(false)
    expect(BotToolIcon.safeParse(icon).success).toBe(false)
  })

  it('validates optional icon on server, input, and paste-add schemas', () => {
    expect(
      BotToolServerSchema.parse({
        name: 'custom-cal',
        url: 'https://mcp.example.com/cal',
        icon: 'calendar'
      })
    ).toMatchObject({ name: 'custom-cal', icon: 'calendar' })

    expect(
      BotToolServerSchema.parse({
        name: 'local-tool',
        command: 'npx',
        args: ['-y', 'tool-mcp'],
        icon: 'https://cdn.example.com/tool.png'
      })
    ).toMatchObject({ name: 'local-tool', icon: 'https://cdn.example.com/tool.png' })

    expect(
      BotToolInputSchema.parse({
        name: 'custom-cal',
        url: 'https://mcp.example.com/cal',
        transport: 'http',
        headers: [],
        icon: 'mail'
      })
    ).toMatchObject({ icon: 'mail' })

    expect(
      BotToolAdd.parse({
        source: 'https://mcp.example.com/cal',
        name: 'custom-cal',
        icon: 'calendar'
      })
    ).toMatchObject({ icon: 'calendar' })

    expect(
      BotToolAdd.safeParse({
        source: 'https://mcp.example.com/cal',
        icon: 'http://insecure.example.com/icon.png'
      }).success
    ).toBe(false)
  })
})

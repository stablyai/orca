import { expect, it } from 'vitest'
import { isOrcaChatLinkLike, parseOrcaChatLink } from './orca-chat-link'

const SESSION = '11111111-2222-4333-8444-555555555555'
const ADDRESS = `orca_session_id:${SESSION}`
const HOST = 'Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE'
const chat = (query: string): string => `orca://chat/${SESSION}?${query}`

it('reads the address each of the two kinds names, in every form an id has', () => {
  expect(parseOrcaChatLink(`orca://chat/${SESSION}`)).toEqual({ address: ADDRESS })
  expect(parseOrcaChatLink(`orca://chat/claude_${SESSION}`)).toEqual({
    address: `orca_session_id:claude_${SESSION}`
  })
  expect(parseOrcaChatLink('orca://dispatch/ctx_0123456789a0')).toEqual({
    address: 'dispatch:ctx_0123456789a0'
  })
})

it('reads the host and the message', () => {
  expect(parseOrcaChatLink(chat(`message=msg_0123456789ab&host=${HOST}`))).toEqual({
    address: ADDRESS,
    host: HOST,
    message: 'msg_0123456789ab'
  })
  expect(parseOrcaChatLink(`orca://dispatch/ctx_0123456789a0?host=${HOST}`)).toEqual({
    address: 'dispatch:ctx_0123456789a0',
    host: HOST
  })
})

it('is no link at all when the host is not one whole fingerprint', () => {
  for (const query of [
    'host',
    'host=',
    'host=abc',
    `host=${HOST}A`,
    `host=${HOST}=`,
    `host=${HOST}&host=${HOST}`,
    `host=${HOST.slice(0, 42)}+`,
    `host=${HOST.slice(0, 40)}%41`
  ]) {
    expect(parseOrcaChatLink(chat(query)), query).toBeNull()
  }
})

it('drops a hint it cannot read and a key it does not know, and still names the chat', () => {
  for (const query of [
    'message=',
    'message=run_1',
    'message=msg_a&message=msg_b',
    'message=msg_%20',
    'turn=4&Host=abc',
    '&=&',
    'host%3D=abc'
  ]) {
    expect(parseOrcaChatLink(chat(query)), query).toEqual({ address: ADDRESS })
  }
})

it('takes nothing but one whole id', () => {
  for (const target of [
    null,
    undefined,
    '',
    'orca://chat',
    'orca://chat/',
    'orca://chat/short',
    `orca://chat/${'a'.repeat(129)}`,
    `orca://chat/${SESSION}?`,
    `orca://chat/${SESSION}/`,
    `orca://chat/${SESSION}/run`,
    `orca://chat/../${SESSION}`,
    `orca://chat/${SESSION}#x`,
    chat('message=msg_a#x'),
    chat('message=msg_a b'),
    chat('message=msg_a\n'),
    chat(`x=${'a'.repeat(1024)}`),
    `orca://chat/${SESSION}\n`,
    ` orca://chat/${SESSION}`,
    `orca://chat/${SESSION}%20`,
    `orca://chat/orca_session_id:${SESSION}`,
    // A terminal's handle is no chat's id.
    'orca://chat/term_11111111-2222-4333-8444-555555555555',
    `ORCA://chat/${SESSION}`,
    `orca://user@chat/${SESSION}`,
    `https://chat/${SESSION}`,
    `orca://bot/${SESSION}`,
    'orca://dispatch/0123456789a0',
    'orca://dispatch/ctx_0123456789a',
    'orca://dispatch/ctx_0123456789a00',
    'orca://dispatch/ctx_0123456789a;',
    'orca://dispatch/run_0123456789a0',
    `orca://dispatch/${SESSION}`
  ]) {
    expect(parseOrcaChatLink(target), String(target)).toBeNull()
  }
})

it('knows a malformed chat link from every other link', () => {
  expect(isOrcaChatLinkLike(chat('host=abc'))).toBe(true)
  expect(isOrcaChatLinkLike('ORCA://dispatch/x y')).toBe(true)
  expect(isOrcaChatLinkLike('orca://chat')).toBe(true)
  expect(isOrcaChatLinkLike('orca://chats/share/a')).toBe(false)
  expect(isOrcaChatLinkLike('orca://bot/abc')).toBe(false)
  expect(isOrcaChatLinkLike('https://example.com/orca://chat/a')).toBe(false)
  expect(isOrcaChatLinkLike(null)).toBe(false)
})

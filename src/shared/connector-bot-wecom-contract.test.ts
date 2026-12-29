import { describe, expect, it } from 'vitest'
import {
  decodeWecomCallback,
  parseWecomConversationExternalId,
  splitWecomText,
  utf8Bytes,
  wecomConversationExternalId,
  wecomReplyAccount
} from './connector-bot-wecom-contract'

describe('WeCom contract', () => {
  it('decodes a callback and keeps the id every reply must quote', () => {
    const message = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_1' },
      body: {
        msgid: 'm1',
        chattype: 'group',
        chatid: 'wrOgQ',
        from: { userid: 'zhangsan' },
        msgtype: 'text',
        text: { content: '@bot hello' }
      }
    })
    expect(message).toMatchObject({
      msgId: 'm1',
      reqId: 'cb_1',
      senderId: 'zhangsan',
      place: { chatType: 'group', chatId: 'wrOgQ' },
      text: '@bot hello',
      unsupported: false
    })
    expect(
      decodeWecomCallback({
        cmd: 'aibot_msg_callback',
        headers: { req_id: 'cb_2' },
        body: {
          msgid: 'm2',
          chattype: 'single',
          from: { userid: 'u1' },
          msgtype: 'image',
          image: {}
        }
      })
    ).toMatchObject({ unsupported: true, text: null, place: { chatType: 'single', userId: 'u1' } })
    // A frame without a message id is not a message.
    expect(
      decodeWecomCallback({ cmd: 'aibot_msg_callback', headers: { req_id: 'cb_3' }, body: {} })
    ).toBeNull()
  })

  it('keeps the caption and every picture of an image or mixed message', () => {
    const image = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_image' },
      body: {
        msgid: 'm_image',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'image',
        image: { url: 'https://qpic.cn/pic', aeskey: 'test_aeskey' }
      }
    })
    expect(image).toMatchObject({
      text: null,
      unsupported: false,
      media: [{ url: 'https://qpic.cn/pic', aeskey: 'test_aeskey', kind: 'image' }]
    })

    const mixed = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_mixed' },
      body: {
        msgid: 'm_mixed',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: 'what is this' } },
            { msgtype: 'image', image: { url: 'https://qpic.cn/one', aeskey: 'key_one' } },
            { msgtype: 'image', image: { url: 'https://qpic.cn/two', aeskey: 'key_two' } }
          ]
        },
        quote: { msgtype: 'text', text: { content: 'earlier words' } }
      }
    })
    expect(mixed).toMatchObject({
      text: 'what is this',
      quoteText: 'earlier words',
      unsupported: false,
      media: [
        { url: 'https://qpic.cn/one', aeskey: 'key_one', kind: 'image' },
        { url: 'https://qpic.cn/two', aeskey: 'key_two', kind: 'image' }
      ]
    })
  })

  it('decodes file, video and quoted-media callbacks', () => {
    const file = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_file' },
      body: {
        msgid: 'm_file',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'file',
        file: { url: 'https://qpic.cn/file', aeskey: 'file_key' }
      }
    })
    expect(file).toMatchObject({
      text: null,
      unsupported: false,
      media: [{ kind: 'file' }]
    })
    const video = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_video' },
      body: {
        msgid: 'm_video',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'video',
        video: { url: 'https://qpic.cn/video', aeskey: 'video_key' }
      }
    })
    expect(video).toMatchObject({ unsupported: false, media: [{ kind: 'video' }] })
    const quoted = decodeWecomCallback({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_quote' },
      body: {
        msgid: 'm_quote',
        chattype: 'group',
        chatid: 'g1',
        from: { userid: 'u1' },
        msgtype: 'text',
        text: { content: '@bot words' },
        quote: {
          msgtype: 'mixed',
          mixed: {
            msg_item: [
              { msgtype: 'text', text: { content: 'quoted words' } },
              { msgtype: 'image', image: { url: 'https://qpic.cn/quote', aeskey: 'quote_key' } }
            ]
          }
        }
      }
    })
    expect(quoted).toMatchObject({
      quoteText: 'quoted words',
      unsupported: false,
      media: [{ kind: 'image' }]
    })
  })

  it('reads a voice transcript as ordinary text and leaves unknown kinds unsupported', () => {
    expect(
      decodeWecomCallback({
        cmd: 'aibot_msg_callback',
        headers: { req_id: 'cb_voice' },
        body: {
          msgid: 'm_voice',
          chattype: 'single',
          from: { userid: 'u1' },
          msgtype: 'voice',
          voice: { content: 'spoken words' }
        }
      })
    ).toMatchObject({ text: 'spoken words', unsupported: false, media: [] })
    expect(
      decodeWecomCallback({
        cmd: 'aibot_msg_callback',
        headers: { req_id: 'cb_file' },
        body: {
          msgid: 'm_file',
          chattype: 'single',
          from: { userid: 'u1' },
          msgtype: 'template_card',
          template_card: {}
        }
      })
    ).toMatchObject({ text: null, unsupported: true, media: [] })
  })

  it('addresses a conversation and its reply account by bot, chat type and chat id', () => {
    const group = wecomConversationExternalId('bot_1', { chatType: 'group', chatId: 'wr:Og' })
    expect(parseWecomConversationExternalId(group)).toEqual({
      wecomBotId: 'bot_1',
      place: { chatType: 'group', chatId: 'wr:Og' }
    })
    const direct = parseWecomConversationExternalId(
      wecomConversationExternalId('bot_1', { chatType: 'single', userId: 'u1' })
    )
    expect(direct?.place).toEqual({ chatType: 'single', userId: 'u1' })
    expect(parseWecomConversationExternalId('telegram:1:u:2')).toBeNull()
    expect(wecomReplyAccount('bot_1')).toBe('wecom:bot_1')
  })

  it('splits long text on character boundaries under the byte limit', () => {
    const text = `${'企'.repeat(7_000)}\n${'a'.repeat(100)}`
    const pieces = splitWecomText(text, 20_480)
    expect(pieces.length).toBe(2)
    for (const piece of pieces) {
      expect(utf8Bytes(piece)).toBeLessThanOrEqual(20_480)
    }
    expect(pieces.join('')).toBe(text)
    expect(splitWecomText('', 10)).toEqual([''])
  })
})

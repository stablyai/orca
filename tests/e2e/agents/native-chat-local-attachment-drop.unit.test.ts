import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../src/shared/agent-session/agent-session-attachments'
import { AgentSessionAttachmentStore } from '../../../src/main/native-chat/agent-session-attachments/agent-session-attachment-store'
import { isCurrentChatAttachment } from '../../../src/main/native-chat/agent-session-attachments/agent-session-attachment-store-membership'
import { setAgentSessionAttachmentStore } from '../../../src/main/native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { saveConvertedAgentImage } from '../../../src/main/native-chat/image-conversion/converted-agent-image-save'
import { attachNativeChatLocalAttachmentPaths } from '../../../src/renderer/src/components/native-chat/attachments/intake/native-chat-local-attachment-drop'
import type { NativeChatAttachmentOwner } from '../../../src/renderer/src/components/native-chat/attachments/uploads/native-chat-attachment-owner'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7gAAAABJRU5ErkJggg==',
  'base64'
)

async function expectSavedPng(attachment: string): Promise<void> {
  const actual = await readFile(attachment)
  expect(actual.length).toBe(PNG.length)
  expect(actual.equals(PNG)).toBe(true)
}

let root: string | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  setAgentSessionAttachmentStore(null)
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

async function fixture(fileName = 'clipboard.png') {
  root = await mkdtemp(path.join(tmpdir(), 'orca-local-chat-attachment-'))
  const storeRoot = path.join(root, AGENT_SESSION_ATTACHMENTS_DIR_NAME)
  const attachmentStore = new AgentSessionAttachmentStore(storeRoot, { hasSession: () => true })
  setAgentSessionAttachmentStore(attachmentStore)
  const source = path.join(root, fileName)
  await writeFile(source, PNG)
  const save = vi.fn(saveConvertedAgentImage)
  const readChunk = vi.fn(
    async ({ filePath, offset, length }: { filePath: string; offset: number; length: number }) => {
      const file = await readFile(filePath)
      const bytes = file.subarray(offset, offset + length)
      return {
        contentBase64: bytes.toString('base64'),
        bytesRead: bytes.length,
        eof: offset + bytes.length >= file.length
      }
    }
  )
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async ({
          filePath,
          checkLocalChatAttachment
        }: {
          filePath: string
          checkLocalChatAttachment?: boolean
        }) => {
          const info = await stat(filePath)
          return {
            size: info.size,
            isDirectory: info.isDirectory(),
            mtime: info.mtimeMs,
            ctime: info.ctimeMs,
            mode: info.mode & 0o777,
            isLocalChatAttachment:
              checkLocalChatAttachment && info.isFile()
                ? await isCurrentChatAttachment(storeRoot, filePath)
                : undefined
          }
        },
        readFileChunk: readChunk,
        saveConvertedImage: save
      }
    }
  })
  return { source, storeRoot, save, readChunk }
}

async function attach(
  inputPath: string,
  owner: NativeChatAttachmentOwner,
  ownerStillCurrent = () => true
) {
  const chips = {
    begin: vi.fn(() => 'chip'),
    resolve: vi.fn((_id: string, _filePath: string) => true),
    drop: vi.fn(() => true),
    attachReferences: vi.fn(() => true)
  }
  const setNotice = vi.fn()
  await attachNativeChatLocalAttachmentPaths({
    reserved: [{ path: inputPath, chipId: 'chip' }],
    owner,
    chips,
    claimedPaths: new Set(),
    isAbandoned: () => false,
    ownerStillCurrent,
    attachResolvedPaths: (_paths, _connectionId, options) => {
      options?.operation?.apply(null)
    },
    setNotice
  })
  return { chips, setNotice }
}

describe('local structured chat image attachment intake', () => {
  it('keeps the exact image bytes after the file named by clipboard or drop is removed', async () => {
    const { source, storeRoot } = await fixture('Screenshot (1).png')
    const { chips } = await attach(source, { kind: 'local', structuredSessionId: 'chat' })
    const attached = chips.resolve.mock.calls[0]?.[1]
    expect(attached).toBeDefined()
    expect(path.dirname(path.dirname(attached!))).toBe(storeRoot)
    expect(path.basename(attached!)).toBe('Screenshot (1).png')
    await rm(source)
    await expectSavedPng(attached!)
  })

  it('keeps an extension-only local image under a portable name without weakening byte validation', async () => {
    const { source, storeRoot } = await fixture('..png')
    const { chips } = await attach(source, { kind: 'local', structuredSessionId: 'chat' })
    const attached = chips.resolve.mock.calls[0]?.[1]
    expect(attached).toBeDefined()
    expect(path.dirname(path.dirname(attached!))).toBe(storeRoot)
    expect(path.basename(attached!)).toBe('image.png')
    await expectSavedPng(attached!)

    await expect(
      saveConvertedAgentImage({
        name: '..jpg',
        bytes: PNG,
        destination: 'chat-store',
        preserveOriginal: true
      })
    ).rejects.toThrow('Not an inline image for the local chat store')
  })

  it.each([
    ['folder/../Screenshot (1): final.png', 'Screenshot (1)_ final.png'],
    ['. .png', ' .png']
  ])('stores and validates the same portable image name for %s', async (name, expected) => {
    const { storeRoot } = await fixture()
    const attached = await saveConvertedAgentImage({
      name,
      bytes: PNG,
      destination: 'chat-store',
      preserveOriginal: true
    })
    expect(path.dirname(path.dirname(attached))).toBe(storeRoot)
    expect(path.basename(attached)).toBe(expected)
    await expectSavedPng(attached)
  })

  it('copies an exported image with the same layout as the current store', async () => {
    const { source, storeRoot } = await fixture()
    const exported = path.join(
      path.dirname(source),
      'export',
      AGENT_SESSION_ATTACHMENTS_DIR_NAME,
      '11111111-2222-4333-8444-555555555555',
      'clipboard.png'
    )
    await mkdir(path.dirname(exported), { recursive: true })
    await writeFile(exported, PNG)

    const { chips } = await attach(exported, { kind: 'local', structuredSessionId: 'chat' })
    const attached = chips.resolve.mock.calls[0][1]
    await rm(exported)
    expect(path.dirname(path.dirname(attached))).toBe(storeRoot)
    await expectSavedPng(attached)
  })

  it('does not copy an already stored image or a terminal-backed chat image', async () => {
    const { source, save } = await fixture()
    const owned = { kind: 'local', structuredSessionId: 'chat' } as const
    const first = await attach(source, owned)
    const existing = first.chips.resolve.mock.calls[0][1]
    save.mockClear()
    const managed = await attach(existing, owned)
    const terminal = await attach(source, { kind: 'local' })
    expect(managed.chips.resolve.mock.calls[0][1]).toBe(existing)
    expect(terminal.chips.resolve.mock.calls[0][1]).toBe(source)
    expect(save).not.toHaveBeenCalled()
  })

  it('does not snapshot a file if its composer changes owners while reading it', async () => {
    const { source, save, readChunk } = await fixture()
    const { chips } = await attach(
      source,
      { kind: 'local', structuredSessionId: 'chat' },
      () => !readChunk.mock.calls.length
    )
    expect(readChunk).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    expect(chips.resolve).not.toHaveBeenCalled()
    expect(chips.drop).toHaveBeenCalledWith('chip')
  })

  it('does not attach or report an obsolete save failure after its composer changes owners', async () => {
    const { source, save } = await fixture()
    save.mockRejectedValueOnce(new Error('store failure'))
    const { chips, setNotice } = await attach(
      source,
      { kind: 'local', structuredSessionId: 'chat' },
      () => !save.mock.calls.length
    )
    expect(save).toHaveBeenCalledOnce()
    expect(chips.resolve).not.toHaveBeenCalled()
    expect(chips.drop).toHaveBeenCalledExactlyOnceWith('chip')
    expect(setNotice).toHaveBeenCalledWith(
      'This workspace changed hosts while attaching — drop the files again.'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'does not persist an image without read permissions',
    async () => {
      const { source, storeRoot } = await fixture()
      await mkdir(storeRoot, { recursive: true })
      await chmod(source, 0)
      try {
        const { chips } = await attach(source, { kind: 'local', structuredSessionId: 'chat' })
        expect(chips.resolve).not.toHaveBeenCalled()
        expect(await readdir(storeRoot)).toEqual([])
      } finally {
        await chmod(source, 0o600)
      }
    }
  )

  it('reports a failed snapshot rather than keeping a raw path with an invalid image', async () => {
    const { source } = await fixture()
    await writeFile(source, 'not an image')
    const { chips, setNotice } = await attach(source, {
      kind: 'local',
      structuredSessionId: 'chat'
    })
    expect(chips.drop).toHaveBeenCalledWith('chip')
    expect(chips.resolve).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith("Couldn't attach clipboard.png.")
  })
})

import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parseZipCentralDirectory, readZipEntryBytes } from './zip-central-directory'
import { readZipCentralDirectoryFromFile, streamZipEntryToFile } from './zip-file-stream'

type FixtureEntry = {
  name: string
  nameBytes?: Uint8Array
  localNameBytes?: Uint8Array
  data: Uint8Array
  method?: 0 | 8
  flags?: number
  overrideUncompressedSize?: number
  overrideLocalUncompressedSize?: number
  overrideCrc32?: number
  forceZip64?: boolean
  omitZip64Extra?: boolean
  useDataDescriptor?: boolean
}

function buildZip(entries: FixtureEntry[], comment = ''): Buffer {
  const chunks: Buffer[] = []
  const centralRecords: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = entry.nameBytes
      ? Buffer.from(entry.nameBytes)
      : Buffer.from(entry.name, 'utf8')
    const localNameBytes = entry.localNameBytes ? Buffer.from(entry.localNameBytes) : nameBytes
    const method = entry.method ?? 8
    const payload = method === 0 ? Buffer.from(entry.data) : deflateRawSync(entry.data)
    const entryCrc = entry.overrideCrc32 ?? crc32(entry.data)
    const uncompressedSize = entry.overrideUncompressedSize ?? entry.data.byteLength
    const localUncompressed = entry.overrideLocalUncompressedSize ?? uncompressedSize
    const compressedSize = payload.byteLength
    const flags = (entry.flags ?? 0) | (entry.useDataDescriptor ? 0x0008 : 0)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(entry.forceZip64 ? 45 : 20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(entry.useDataDescriptor ? 0 : entryCrc, 14)
    local.writeUInt32LE(
      entry.useDataDescriptor ? 0 : entry.forceZip64 ? 0xffff_ffff : compressedSize,
      18
    )
    local.writeUInt32LE(
      entry.useDataDescriptor ? 0 : entry.forceZip64 ? 0xffff_ffff : localUncompressed,
      22
    )
    local.writeUInt16LE(localNameBytes.byteLength, 26)
    local.writeUInt16LE(0, 28)

    chunks.push(local, localNameBytes, payload)
    let localBytes = local.byteLength + localNameBytes.byteLength + payload.byteLength
    if (entry.useDataDescriptor) {
      const dd = Buffer.alloc(16)
      dd.writeUInt32LE(0x08074b50, 0)
      dd.writeUInt32LE(entryCrc, 4)
      dd.writeUInt32LE(compressedSize, 8)
      dd.writeUInt32LE(uncompressedSize, 12)
      chunks.push(dd)
      localBytes += dd.byteLength
    }

    let extra = Buffer.alloc(0)
    if (entry.forceZip64 && !entry.omitZip64Extra) {
      extra = Buffer.alloc(28)
      extra.writeUInt16LE(0x0001, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(uncompressedSize), 4)
      extra.writeBigUInt64LE(BigInt(compressedSize), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
    }

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(entry.forceZip64 ? 45 : 20, 4)
    central.writeUInt16LE(entry.forceZip64 ? 45 : 20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(entryCrc, 16)
    central.writeUInt32LE(entry.forceZip64 ? 0xffff_ffff : compressedSize, 20)
    central.writeUInt32LE(entry.forceZip64 ? 0xffff_ffff : uncompressedSize, 24)
    central.writeUInt16LE(nameBytes.byteLength, 28)
    central.writeUInt16LE(extra.byteLength, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt32LE(entry.forceZip64 ? 0xffff_ffff : offset, 42)
    centralRecords.push(central, nameBytes, extra)
    offset += localBytes
  }

  const cdOffset = offset
  const cdBuffer = Buffer.concat(centralRecords)
  chunks.push(cdBuffer)

  const useZip64Eocd = entries.some((entry) => entry.forceZip64)
  if (useZip64Eocd) {
    const zip64EocdOffset = cdOffset + cdBuffer.byteLength
    const z64 = Buffer.alloc(56)
    z64.writeUInt32LE(0x06064b50, 0)
    z64.writeBigUInt64LE(44n, 4)
    z64.writeUInt16LE(45, 12)
    z64.writeUInt16LE(45, 14)
    z64.writeUInt32LE(0, 16)
    z64.writeUInt32LE(0, 20)
    z64.writeBigUInt64LE(BigInt(entries.length), 24)
    z64.writeBigUInt64LE(BigInt(entries.length), 32)
    z64.writeBigUInt64LE(BigInt(cdBuffer.byteLength), 40)
    z64.writeBigUInt64LE(BigInt(cdOffset), 48)

    const loc = Buffer.alloc(20)
    loc.writeUInt32LE(0x07064b50, 0)
    loc.writeUInt32LE(0, 4)
    loc.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
    loc.writeUInt32LE(1, 16)
    chunks.push(z64, loc)
  }

  const commentBytes = Buffer.from(comment, 'utf8')
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(useZip64Eocd ? 0xffff : entries.length, 8)
  eocd.writeUInt16LE(useZip64Eocd ? 0xffff : entries.length, 10)
  eocd.writeUInt32LE(useZip64Eocd ? 0xffff_ffff : cdBuffer.byteLength, 12)
  eocd.writeUInt32LE(useZip64Eocd ? 0xffff_ffff : cdOffset, 16)
  eocd.writeUInt16LE(commentBytes.byteLength, 20)
  chunks.push(eocd, commentBytes)
  return Buffer.concat(chunks)
}

describe('native zlib zip-reader', () => {
  it('reads stored, deflated, empty, data-descriptor, commented, ZIP64, Latin-1, and non-zero byteOffset subarrays', async () => {
    const zip = buildZip(
      [
        { name: 'stored.txt', data: Buffer.from('hello stored'), method: 0 },
        { name: 'deflated.txt', data: Buffer.from('hello deflated '.repeat(100)), method: 8 },
        { name: 'empty.txt', data: Buffer.alloc(0), method: 8 },
        {
          name: 'dd.txt',
          data: Buffer.from('data descriptor payload'),
          method: 8,
          useDataDescriptor: true
        },
        { name: 'z64.txt', data: Buffer.from('zip64 entry'), method: 8, forceZip64: true },
        {
          name: 'é.txt',
          nameBytes: Uint8Array.from([0xe9, 0x2e, 0x74, 0x78, 0x74]),
          data: Buffer.from('latin1')
        }
      ],
      'archive comment'
    )
    // Simulate a CRX3 subarray view with a non-zero byteOffset.
    const wrapped = Buffer.concat([Buffer.alloc(37, 0xaa), zip, Buffer.alloc(11, 0xbb)])
    const view = wrapped.subarray(37, 37 + zip.byteLength)

    const entries = parseZipCentralDirectory(view, 100)
    expect(entries.map((entry) => entry.name)).toEqual([
      'stored.txt',
      'deflated.txt',
      'empty.txt',
      'dd.txt',
      'z64.txt',
      'é.txt'
    ])
    expect(Buffer.from(await readZipEntryBytes(view, entries[0], 1024)).toString('utf8')).toBe(
      'hello stored'
    )
    expect(Buffer.from(await readZipEntryBytes(view, entries[1], 4096)).toString('utf8')).toBe(
      'hello deflated '.repeat(100)
    )
    expect((await readZipEntryBytes(view, entries[2], 0)).byteLength).toBe(0)
    expect(Buffer.from(await readZipEntryBytes(view, entries[3], 1024)).toString('utf8')).toBe(
      'data descriptor payload'
    )
    expect(Buffer.from(await readZipEntryBytes(view, entries[4], 1024)).toString('utf8')).toBe(
      'zip64 entry'
    )
    expect(Buffer.from(await readZipEntryBytes(view, entries[5], 1024)).toString('utf8')).toBe(
      'latin1'
    )

    // Exact 22-byte empty ZIP archive.
    expect(parseZipCentralDirectory(buildZip([]), 10)).toEqual([])
  })

  it('ignores spurious PK\\x06\\x07 bytes inside a non-ZIP64 central directory and rejects malformed/spoofed archives', async () => {
    // Valid non-ZIP64 archive whose last entry filename puts PK\x06\x07 exactly 20 bytes before EOCD.
    const validWithSig = buildZip([
      {
        name: 'assets/PK\x06\x071234567890123456',
        data: Buffer.from('safe')
      }
    ])
    const parsedValid = parseZipCentralDirectory(validWithSig, 10)
    expect(parsedValid).toHaveLength(1)
    expect(
      Buffer.from(await readZipEntryBytes(validWithSig, parsedValid[0], 64)).toString('utf8')
    ).toBe('safe')

    // CRC mismatch.
    const badCrc = buildZip([
      { name: 'bad.txt', data: Buffer.from('corrupt'), overrideCrc32: 0xdeadbeef }
    ])
    const [badEntry] = parseZipCentralDirectory(badCrc, 10)
    await expect(readZipEntryBytes(badCrc, badEntry, 1024)).rejects.toThrow('CRC-32 mismatch')

    // Lying header claims 16 bytes while compressed stream expands to 2 MiB; bounded to declared size.
    const bomb = buildZip([
      {
        name: 'bomb.bin',
        data: Buffer.alloc(2 * 1024 * 1024, 0x41),
        overrideUncompressedSize: 16,
        useDataDescriptor: true
      }
    ])
    const [bombEntry] = parseZipCentralDirectory(bomb, 10)
    await expect(readZipEntryBytes(bomb, bombEntry, 512 * 1024 * 1024)).rejects.toThrow(
      'unpacked size mismatch'
    )

    // 1-byte overflow at remainingBudget === 0 reports maximum unpacked size.
    const tinyOverflow = buildZip([
      {
        name: 'one.bin',
        data: Buffer.from('x'),
        overrideUncompressedSize: 0,
        useDataDescriptor: true
      }
    ])
    const [tinyEntry] = parseZipCentralDirectory(tinyOverflow, 10)
    await expect(readZipEntryBytes(tinyOverflow, tinyEntry, 0)).rejects.toThrow(
      'maximum unpacked size'
    )

    // Encrypted entry rejected.
    const encrypted = buildZip([{ name: 'secret.txt', data: Buffer.from('nope'), flags: 0x0001 }])
    expect(() => parseZipCentralDirectory(encrypted, 10)).toThrow('Encrypted ZIP')

    // Invalid UTF-8 when bit 11 is set is rejected.
    const badUtf8 = buildZip([
      {
        name: 'bad',
        nameBytes: Uint8Array.from([0xff, 0xfe]),
        data: Buffer.from('x'),
        flags: 0x0800
      }
    ])
    expect(() => parseZipCentralDirectory(badUtf8, 10)).toThrow()

    // Missing ZIP64 extra field for sentinel entry is rejected.
    const missingZ64 = buildZip([
      { name: 'z.txt', data: Buffer.from('x'), forceZip64: true, omitZip64Extra: true }
    ])
    expect(() => parseZipCentralDirectory(missingZ64, 10)).toThrow('missing ZIP64 extra field')

    // Local/central filename spoofing is rejected.
    const spoofedName = buildZip([
      {
        name: 'benign.txt',
        localNameBytes: Buffer.from('malice.txt', 'utf8'),
        data: Buffer.from('payload')
      }
    ])
    const [spoofedEntry] = parseZipCentralDirectory(spoofedName, 10)
    await expect(readZipEntryBytes(spoofedName, spoofedEntry, 1024)).rejects.toThrow(
      'filename mismatch'
    )
  })

  it('streams incompressible multi-chunk entries safely under short reads, slow writes, bombs, and abort', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-zip-reader-'))
    try {
      // 300 KiB incompressible random payload exercises multi-chunk (>64 KiB) streaming.
      const randomPayload = randomBytes(300 * 1024)
      const emptyPayload = Buffer.alloc(0)
      const archivePath = join(dir, 'release.zip')
      const archiveBuf = buildZip([
        { name: 'tool', data: randomPayload, method: 8, useDataDescriptor: true },
        { name: 'empty', data: emptyPayload, method: 0 }
      ])
      await writeFile(archivePath, archiveBuf)

      const outDir = join(dir, 'out')
      await mkdir(outDir)
      const archiveHandle = await open(archivePath, 'r')
      // Wrap read() to simulate short reads (200 B first, then 4 KiB) that previously caused buffer reuse races & drain deadlocks.
      let readCalls = 0
      const shortReadHandle: FileHandle = Object.create(archiveHandle, {
        read: {
          value: (buf: Uint8Array, offset: number, length: number, position: number | null) => {
            readCalls += 1
            const cap = readCalls === 1 ? 200 : 4096
            return archiveHandle.read(buf, offset, Math.min(length, cap), position)
          }
        }
      })

      try {
        const entries = await readZipCentralDirectoryFromFile(
          archiveHandle,
          archiveBuf.byteLength,
          10,
          1024 * 1024
        )
        expect(entries.map((entry) => entry.name)).toEqual(['tool', 'empty'])

        const toolHandle = await open(join(outDir, 'tool'), 'wx', 0o700)
        // Slow write handle to exercise backpressure between inflater and disk writes.
        const slowWriteHandle: FileHandle = Object.create(toolHandle, {
          write: {
            value: async (buf: Uint8Array, offset: number, length: number) => {
              await new Promise<void>((resolve) => setImmediate(resolve))
              return toolHandle.write(buf, offset, length)
            }
          }
        })
        try {
          const written = await streamZipEntryToFile(
            shortReadHandle,
            entries[0],
            slowWriteHandle,
            randomPayload.byteLength
          )
          expect(written).toBe(randomPayload.byteLength)
        } finally {
          await toolHandle.close()
        }

        const emptyHandle = await open(join(outDir, 'empty'), 'wx', 0o700)
        try {
          expect(await streamZipEntryToFile(archiveHandle, entries[1], emptyHandle, 0)).toBe(0)
        } finally {
          await emptyHandle.close()
        }

        // Mid-stream abort cleanly rejects.
        const controller = new AbortController()
        const abortOut = await open(join(outDir, 'aborted'), 'wx', 0o700)
        let abortWrites = 0
        const abortingWriteHandle: FileHandle = Object.create(abortOut, {
          write: {
            value: async (buf: Uint8Array, offset: number, length: number) => {
              abortWrites += 1
              if (abortWrites === 2) {
                controller.abort(new Error('cancelled'))
              }
              return abortOut.write(buf, offset, length)
            }
          }
        })
        try {
          await expect(
            streamZipEntryToFile(
              archiveHandle,
              entries[0],
              abortingWriteHandle,
              randomPayload.byteLength,
              controller.signal
            )
          ).rejects.toThrow()
        } finally {
          await abortOut.close()
        }
      } finally {
        await archiveHandle.close()
      }
      const extracted = await readFile(join(outDir, 'tool'))
      expect(extracted.byteLength).toBe(randomPayload.byteLength)
      expect(extracted.equals(randomPayload)).toBe(true)
      expect((await readFile(join(outDir, 'empty'))).byteLength).toBe(0)

      // Lying zip bomb on streaming path must reject immediately with "larger than expected".
      const bombPath = join(dir, 'bomb.zip')
      const bombBuf = buildZip([
        {
          name: 'tool',
          data: Buffer.alloc(128 * 1024, 0x42),
          overrideUncompressedSize: 16,
          useDataDescriptor: true
        }
      ])
      await writeFile(bombPath, bombBuf)
      const bombHandle = await open(bombPath, 'r')
      const bombOut = await open(join(dir, 'bomb-out'), 'wx', 0o700)
      try {
        const [bombEntry] = await readZipCentralDirectoryFromFile(
          bombHandle,
          bombBuf.byteLength,
          10,
          1024 * 1024
        )
        await expect(streamZipEntryToFile(bombHandle, bombEntry, bombOut, 16)).rejects.toThrow(
          'larger than expected'
        )
      } finally {
        await bombOut.close()
        await bombHandle.close()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

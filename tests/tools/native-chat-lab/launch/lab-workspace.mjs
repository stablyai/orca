import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const FILES = {
  'README.md': '# Demo app\n\nA small order service. Nothing here is real.\n',
  'package.json': `${JSON.stringify({ name: 'demo-app', private: true, scripts: { test: 'vitest run', build: 'tsc -p .' } }, null, 2)}\n`,
  'src/orders/total.ts':
    'export type Line = { price: number; quantity: number }\n\nexport function orderTotal(lines: Line[]): number {\n  let total = 0\n  for (const line of lines) {\n    total += line.price * line.quantity\n  }\n  return total\n}\n',
  'src/orders/discount.ts':
    'export function applyDiscount(total: number, percent: number): number {\n  return total - total * percent\n}\n',
  'src/server.ts':
    "import { orderTotal } from './orders/total'\n\nexport function handle(lines: { price: number; quantity: number }[]) {\n  return { total: orderTotal(lines) }\n}\n",
  'tests/total.test.ts':
    "import { expect, test } from 'vitest'\nimport { orderTotal } from '../src/orders/total'\n\ntest('adds lines', () => {\n  expect(orderTotal([{ price: 2, quantity: 3 }])).toBe(6)\n})\n"
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

/** A gradient with a grid over it, so scaling and cropping are easy to see. */
function gradientPng(width, height, from, to) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const start = y * (width * 3 + 1) + 1
    for (let x = 0; x < width; x += 1) {
      const mix = (x / width + y / height) / 2
      const line = x % 80 === 0 || y % 80 === 0 ? 40 : 0
      for (let channel = 0; channel < 3; channel += 1) {
        const value = from[channel] + (to[channel] - from[channel]) * mix + line
        rows[start + x * 3 + channel] = Math.min(255, Math.round(value))
      }
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const IMAGES = {
  'wide.png': [1280, 640, [46, 92, 160], [212, 120, 90]],
  'tall.png': [480, 960, [60, 120, 90], [230, 190, 90]],
  'square.png': [640, 640, [120, 70, 150], [90, 190, 200]],
  'small.png': [120, 90, [190, 80, 80], [90, 90, 190]]
}

/** A throwaway git repo with source files to link to and generated images; returns its real path. */
export function writeLabWorkspace(directory) {
  for (const [name, text] of Object.entries(FILES)) {
    const file = path.join(directory, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  mkdirSync(path.join(directory, 'images'))
  for (const [name, image] of Object.entries(IMAGES)) {
    writeFileSync(path.join(directory, 'images', name), gradientPng(...image))
  }
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Lab', '-c', 'user.email=lab@example.invalid', ...args], {
      cwd: directory,
      stdio: 'ignore',
      env: {
        // A caller's GIT_DIR would send this commit to the caller's repository.
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))
        ),
        GIT_CONFIG_GLOBAL: path.join(directory, '.none'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    })
  git('init', '-b', 'main')
  git('add', '.')
  git('-c', 'commit.gpgsign=false', 'commit', '-m', 'Demo app')
  return realpathSync(directory)
}

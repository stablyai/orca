#!/usr/bin/env node
// Writes the clips in speech-clips.json as 16 kHz mono WAV files with the macOS voices. No microphone, no playback.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const outDir = process.argv[2]
if (!outDir) {
  console.error('usage: make-speech-clips.mjs <output-dir>')
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })
const { clips } = JSON.parse(readFileSync(join(import.meta.dirname, 'speech-clips.json'), 'utf8'))
for (const clip of clips) {
  const aiff = join(outDir, `${clip.id}.aiff`)
  execFileSync('say', ['-v', clip.voice, '-o', aiff, clip.text])
  execFileSync('afconvert', [
    '-f',
    'WAVE',
    '-d',
    'LEI16@16000',
    '-c',
    '1',
    aiff,
    join(outDir, `${clip.id}.wav`)
  ])
  rmSync(aiff)
}
console.log(`${clips.length} clips in ${outDir}`)

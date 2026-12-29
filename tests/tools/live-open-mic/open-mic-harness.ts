// Feeds speech clips through Orca's real speech host and Live turn-taking at the speed a microphone would,
// and times what a listener would see. Run: node --import tsx tests/tools/live-open-mic/run-open-mic-speech.ts
import { fork } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../src/shared/app-lifecycle/app-environment'
import { LiveAgentOnlyLane } from '../../../src/shared/live/live-agent-only-lane'
import type { LiveLaneInput } from '../../../src/shared/live/live-session-protocol'
import { LiveTurnTaking } from '../../../src/shared/live/live-turn-taking'
import { ModelManager } from '../../../src/main/speech/model-manager'
import { SttService, type SttEvent } from '../../../src/main/speech/stt-service'
import { spawnSttWorkerWithCpuFallback } from '../../../src/main/speech/stt-worker-cpu-fallback'
import {
  SttWorkerChildProcess,
  type SttWorkerProcess
} from '../../../src/main/speech/stt-worker-process'

export const SAMPLE_RATE = 16000
// The renderer's capture worklet posts 100 ms frames.
const FRAME_SAMPLES = SAMPLE_RATE / 10
const SPEECH_LEVEL = 0.02

export type Clip = { id: string; lang: string; text: string; samples: Float32Array }

export type TimelineEvent = { at: number; kind: string; text?: string }

export type ClipTiming = {
  clip: string
  lang: string
  reference: string
  heard: string
  /** ms from the first spoken sample to the first text on screen. */
  firstTextMs: number | null
  /** ms from the last spoken sample to the segment's final text. */
  finalMs: number | null
  /** ms from the last spoken sample to the turn reaching the agent. */
  sentMs: number | null
  wordErrors: number
  words: number
}

export function readWav(path: string): Float32Array {
  const file = readFileSync(path)
  let offset = 12
  while (offset + 8 <= file.length) {
    const id = file.toString('ascii', offset, offset + 4)
    const size = file.readUInt32LE(offset + 4)
    if (id === 'data') {
      const samples = new Float32Array(Math.floor(size / 2))
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = file.readInt16LE(offset + 8 + i * 2) / 0x8000
      }
      return samples
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`No audio data in ${path}`)
}

export function loadClips(clipDir: string): Map<string, Clip> {
  const manifest: { clips: { id: string; lang: string; text: string }[] } = JSON.parse(
    readFileSync(join(__dirname, 'speech-clips.json'), 'utf8')
  )
  return new Map(
    manifest.clips.map((clip) => [
      clip.id,
      { ...clip, samples: readWav(join(clipDir, `${clip.id}.wav`)) }
    ])
  )
}

function speechBounds(samples: Float32Array): { first: number; last: number } {
  let first = 0
  while (first < samples.length && Math.abs(samples[first]) < SPEECH_LEVEL) {
    first += 1
  }
  let last = samples.length - 1
  while (last > first && Math.abs(samples[last]) < SPEECH_LEVEL) {
    last -= 1
  }
  return { first, last }
}

export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** Word-level edit distance. */
export function wordErrors(reference: string, heard: string): { errors: number; words: number } {
  const a = normalizeWords(reference)
  const b = normalizeWords(heard)
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return { errors: row[b.length], words: a.length }
}

function spawnWorkerFromSource(options: { cpuOnly: boolean }): SttWorkerProcess {
  const child = fork(join(__dirname, '../../../src/main/speech/stt-worker.ts'), [], {
    serialization: 'advanced',
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...process.env, ...(options.cpuOnly ? { TRANSCRIBE_BACKENDS: 'cpu' } : {}) }
  })
  const worker = new SttWorkerChildProcess({
    send: (message) => child.connected && child.send(message, () => undefined),
    kill: () => child.kill('SIGKILL')
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    if (process.env.LIVE_HARNESS_VERBOSE) {
      process.stderr.write(chunk)
    }
  })
  child.on('message', (message) => worker.receiveMessage(message))
  child.on('error', () => undefined)
  child.on('exit', (code) => worker.receiveExit(code))
  return worker
}

export function createSpeechHost(
  modelsDir: string,
  resolveCloudTarget?: ConstructorParameters<typeof SttService>[3]
): { stt: SttService; models: ModelManager } {
  setAppEnvironment({
    getPath: () => modelsDir,
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0-live-harness',
    isPackaged: () => false,
    onWillQuit: () => undefined,
    exit: (code) => process.exit(code),
    getAppMetrics: () => []
  })
  const models = new ModelManager(
    modelsDir,
    () => {
      throw new Error('The harness downloads nothing; place the model files first.')
    },
    async () => true
  )
  const spawn = (): SttWorkerProcess =>
    spawnSttWorkerWithCpuFallback(spawnWorkerFromSource, {
      allowGpu: () => !process.env.LIVE_HARNESS_CPU,
      markGpuFailed: () => undefined
    })
  return { stt: new SttService(models, spawn, undefined, resolveCloudTarget), models }
}

const sleepUntil = (at: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, at - performance.now())))

export type ScenarioStep = { clip: string; gapAfterMs: number }

export type ScenarioRun = {
  timings: ClipTiming[]
  events: TimelineEvent[]
  sent: { at: number; text: string }[]
  commands: { at: number; command: string }[]
}

/** Speaks `steps` into an already started session; `onEvent` wiring is the caller's `start`. */
export async function runScenario(args: {
  clips: Map<string, Clip>
  steps: ScenarioStep[]
  /** Starts the speech session and returns how to feed and stop it. */
  start: (sink: (event: SttEvent) => void) => Promise<{
    feed: (samples: Float32Array) => void
    stop: () => Promise<void>
  }>
  agentWorking?: () => boolean
  onInterrupt?: () => void
}): Promise<ScenarioRun> {
  const events: TimelineEvent[] = []
  const sent: { at: number; text: string }[] = []
  const commands: { at: number; command: string }[] = []
  const laneInputs: (LiveLaneInput & { at: number })[] = []
  const clock = {
    now: () => performance.now(),
    setTimer: (run: () => void, ms: number) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    }
  }
  const lane = new LiveAgentOnlyLane(
    () => ({
      send: (text) => {
        sent.push({ at: performance.now(), text })
        return true
      },
      isWorking: () => args.agentWorking?.() ?? false,
      interrupt: () => args.onInterrupt?.()
    }),
    clock,
    { onOutbox: () => undefined, onNotice: () => undefined }
  )
  const turns = new LiveTurnTaking(clock, (input) => {
    laneInputs.push({ ...input, at: performance.now() })
    if (input.type === 'command') {
      commands.push({ at: performance.now(), command: input.command })
    }
    lane.accept(input)
  })
  const session = await args.start((event) => {
    const at = performance.now()
    if (event.type === 'partial') {
      events.push({ at, kind: 'partial', text: event.text })
      turns.partial(event.text ?? '')
    } else if (event.type === 'final') {
      events.push({ at, kind: 'final', text: event.text })
      turns.final(event.text ?? '')
    } else if (event.type === 'speech-pending') {
      events.push({ at, kind: event.pending ? 'speech-start' : 'speech-end' })
      turns.speech(event.pending)
    } else {
      events.push({ at, kind: event.type, text: event.type === 'error' ? event.error : undefined })
    }
  })

  // One continuous signal, as a microphone gives: clips with silence between them.
  const lead = new Float32Array(SAMPLE_RATE / 2)
  const parts: Float32Array[] = [lead]
  const marks: { clip: Clip; first: number; last: number }[] = []
  let length = lead.length
  for (const step of args.steps) {
    const clip = args.clips.get(step.clip)
    if (!clip) {
      throw new Error(`Unknown clip: ${step.clip}`)
    }
    const bounds = speechBounds(clip.samples)
    marks.push({ clip, first: length + bounds.first, last: length + bounds.last })
    parts.push(clip.samples, new Float32Array(Math.round((step.gapAfterMs / 1000) * SAMPLE_RATE)))
    length += clip.samples.length + Math.round((step.gapAfterMs / 1000) * SAMPLE_RATE)
  }
  const signal = new Float32Array(length)
  let offset = 0
  for (const part of parts) {
    signal.set(part, offset)
    offset += part.length
  }

  const startedAt = performance.now()
  for (let frame = 0; frame * FRAME_SAMPLES < signal.length; frame += 1) {
    // A frame exists only once its last sample has been spoken.
    await sleepUntil(startedAt + ((frame + 1) * FRAME_SAMPLES * 1000) / SAMPLE_RATE)
    session.feed(signal.slice(frame * FRAME_SAMPLES, (frame + 1) * FRAME_SAMPLES))
  }
  await new Promise((resolve) => setTimeout(resolve, 1500))
  await session.stop()
  lane.close()

  const wallOf = (sample: number): number => startedAt + (sample * 1000) / SAMPLE_RATE
  const timings = marks.map(({ clip, first, last }, index): ClipTiming => {
    const from = wallOf(first)
    const spokenBy = wallOf(last)
    const until = index + 1 < marks.length ? wallOf(marks[index + 1].first) : Infinity
    const mine = events.filter((event) => event.at >= from && event.at < until)
    const firstText = mine.find(
      (event) => (event.kind === 'partial' || event.kind === 'final') && event.text
    )
    const finals = mine.filter((event) => event.kind === 'final' && event.at >= spokenBy)
    const lastFinal = finals.at(-1)
    const heard = mine
      .filter((event) => event.kind === 'final')
      .map((event) => event.text ?? '')
      .join(' ')
    const delivered = sent.find((message) => message.at >= spokenBy && message.at < until)
    const { errors, words } = wordErrors(clip.text, heard)
    return {
      clip: clip.id,
      lang: clip.lang,
      reference: clip.text,
      heard,
      firstTextMs: firstText ? Math.round(firstText.at - from) : null,
      finalMs: lastFinal ? Math.round(lastFinal.at - spokenBy) : null,
      sentMs: delivered ? Math.round(delivered.at - spokenBy) : null,
      wordErrors: errors,
      words
    }
  })
  return {
    timings,
    events: events.map((event) => ({ ...event, at: Math.round(event.at - startedAt) })),
    sent: sent.map((message) => ({ ...message, at: Math.round(message.at - startedAt) })),
    commands: commands.map((command) => ({ ...command, at: Math.round(command.at - startedAt) }))
  }
}

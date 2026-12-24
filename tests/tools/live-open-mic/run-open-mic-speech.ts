// Compares speech models on the same clips through the open-mic pipeline.
// node --import tsx tests/tools/live-open-mic/run-open-mic-speech.ts --models <dir> --clips <dir> [--model <id>]... [--json <file>]
import { writeFileSync } from 'node:fs'
import {
  createSpeechHost,
  loadClips,
  runScenario,
  SAMPLE_RATE,
  type ClipTiming,
  type ScenarioStep
} from './open-mic-harness'

function option(name: string): string[] {
  const values: string[] = []
  process.argv.forEach((arg, index) => {
    if (arg === `--${name}` && process.argv[index + 1]) {
      values.push(process.argv[index + 1])
    }
  })
  return values
}

const modelsDir = option('models')[0]
const clipDir = option('clips')[0]
if (!modelsDir || !clipDir) {
  console.error('usage: run-open-mic-speech.ts --models <dir> --clips <dir> [--model <id>]...')
  process.exit(1)
}
const modelIds = option('model')
const models =
  modelIds.length > 0
    ? modelIds
    : ['nemotron-3.5-asr-streaming-0.6b', 'parakeet-tdt-0.6b-v3-int8', 'whisper-large-v3-turbo']
// 'open-mic' is what Live uses; 'dictation' is the model's own dictation path, for comparison.
const modes = option('mode').length > 0 ? option('mode') : ['open-mic']
const language = option('language')[0]

// Each clip is its own turn: 2.5 s of silence is past every turn-end pause.
const STEPS: ScenarioStep[] = [
  'en1',
  'es1',
  'mix1',
  'en2',
  'es2',
  'mix2',
  'en3',
  'es3',
  'stop_en',
  'stop_es'
].map((clip) => ({ clip, gapAfterMs: 2500 }))

const median = (values: number[]): number | null => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)]
}
const max = (values: number[]): number | null => (values.length ? Math.max(...values) : null)
const numbers = (values: (number | null)[]): number[] =>
  values.filter((value): value is number => value !== null)

async function main(): Promise<void> {
  const clips = loadClips(clipDir)
  const report: Record<string, unknown>[] = []
  for (const modelId of models) {
    for (const mode of modes) {
      const { stt } = createSpeechHost(modelsDir)
      const owner = 'live-harness'
      const loadStartedAt = performance.now()
      let loadMs = 0
      let timings: ClipTiming[] = []
      try {
        const run = await runScenario({
          clips,
          steps: STEPS,
          start: async (sink) => {
            await stt.startDictation(
              modelId,
              sink,
              [],
              owner,
              language ? { dictationLanguage: language } : undefined,
              { openMic: mode === 'open-mic' }
            )
            loadMs = Math.round(performance.now() - loadStartedAt)
            return {
              feed: (samples) => void stt.feedAudio(samples, SAMPLE_RATE, owner),
              stop: () => stt.stopDictation(owner)
            }
          }
        })
        timings = run.timings
        const wordsTotal = timings.reduce((total, timing) => total + timing.words, 0)
        const errorsTotal = timings.reduce((total, timing) => total + timing.wordErrors, 0)
        const byLang = (lang: string): string => {
          const mine = timings.filter((timing) => timing.lang === lang)
          const words = mine.reduce((total, timing) => total + timing.words, 0)
          const errors = mine.reduce((total, timing) => total + timing.wordErrors, 0)
          return `${((errors / words) * 100).toFixed(1)}%`
        }
        const summary = {
          model: modelId,
          mode,
          loadMs,
          firstTextMedianMs: median(numbers(timings.map((timing) => timing.firstTextMs))),
          firstTextMaxMs: max(numbers(timings.map((timing) => timing.firstTextMs))),
          finalMedianMs: median(numbers(timings.map((timing) => timing.finalMs))),
          finalMaxMs: max(numbers(timings.map((timing) => timing.finalMs))),
          sentMedianMs: median(numbers(timings.map((timing) => timing.sentMs))),
          wer: `${((errorsTotal / wordsTotal) * 100).toFixed(1)}%`,
          werEn: byLang('en'),
          werEs: byLang('es'),
          werMixed: byLang('mixed'),
          commands: run.commands.map((command) => command.command).join(',')
        }
        report.push({ ...summary, timings, events: run.events, sent: run.sent })
        console.log(JSON.stringify(summary))
        for (const timing of timings) {
          console.log(
            `  ${timing.clip.padEnd(8)} first ${String(timing.firstTextMs).padStart(5)} ms  final ${String(timing.finalMs).padStart(5)} ms  sent ${String(timing.sentMs).padStart(5)} ms  errors ${timing.wordErrors}/${timing.words}  "${timing.heard}"`
          )
        }
      } catch (error) {
        console.log(JSON.stringify({ model: modelId, mode, error: String(error) }))
      } finally {
        await stt.stopDictation(owner, { discard: true }).catch(() => undefined)
        await stt.unloadIdleModel().catch(() => undefined)
      }
    }
  }
  const jsonPath = option('json')[0]
  if (jsonPath) {
    writeFileSync(jsonPath, JSON.stringify(report, null, 2))
  }
}

void main().then(() => process.exit(0))

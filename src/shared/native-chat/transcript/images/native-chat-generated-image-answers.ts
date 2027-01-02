import { normalizeRuntimePathForComparison } from '../../../file-access/cross-platform-path'
import { routeNativeChatHref } from '../../file-access/native-chat-href-routing'
import {
  isGeneratedImageOperation,
  NATIVE_CHAT_GENERATED_IMAGE_PRESENTATION
} from './native-chat-generated-image'
import {
  isImageRefBlock,
  type NativeChatImageRefBlock,
  type NativeChatMessage
} from '../../native-chat-types'
import { withoutCardAnswerSteers } from '../folding/native-chat-card-answer-steers'
import { nativeChatTurnFoldRow } from '../folding/native-chat-turn-fold'

export type NativeChatMarkdownImageSources = (message: NativeChatMessage) => readonly string[]
type Segment = { images: number[]; answer: number | undefined }

const stripped = new WeakMap<NativeChatMessage, NativeChatMessage>()
const projected = new WeakMap<
  NativeChatMessage,
  {
    images: readonly NativeChatImageRefBlock[]
    sources: NativeChatMarkdownImageSources
    synthetic: boolean
    message: NativeChatMessage
  }
>()

function imageKey(image: NativeChatImageRefBlock): string {
  return image.path !== undefined
    ? `path:${normalizeRuntimePathForComparison(image.path)}`
    : `url:${image.url ?? ''}`
}

function markdownImageKey(source: string): string {
  const route = routeNativeChatHref(source)
  return route.kind === 'file'
    ? `path:${normalizeRuntimePathForComparison(route.pathText)}`
    : `url:${source}`
}

function withoutGeneratedPreview(message: NativeChatMessage): NativeChatMessage {
  let result = stripped.get(message)
  if (!result) {
    result = { ...message, blocks: message.blocks.filter((block) => block.type !== 'image-ref') }
    stripped.set(message, result)
  }
  return result
}

function answerWithImages(
  answer: NativeChatMessage,
  images: readonly NativeChatImageRefBlock[],
  sources: NativeChatMarkdownImageSources,
  synthetic: boolean
): NativeChatMessage {
  const cached = projected.get(answer)
  if (
    cached &&
    cached.synthetic === synthetic &&
    cached.sources === sources &&
    cached.images.length === images.length &&
    cached.images.every((image, i) => image === images[i])
  ) {
    return cached.message
  }
  const blocks = synthetic
    ? answer.blocks.filter(
        (block) => block.type !== 'image-ref' && !isGeneratedImageOperation(block)
      )
    : answer.blocks
  const shown = new Set([
    ...blocks.filter(isImageRefBlock).map(imageKey),
    ...sources(answer).map(markdownImageKey)
  ])
  const missing = images.filter((image) => {
    const key = imageKey(image)
    if (shown.has(key)) {
      return false
    }
    shown.add(key)
    return true
  })
  const message =
    !synthetic && missing.length === 0
      ? answer
      : {
          ...answer,
          blocks: [
            ...blocks,
            ...(synthetic
              ? [
                  {
                    type: 'text' as const,
                    text: '',
                    presentation: NATIVE_CHAT_GENERATED_IMAGE_PRESENTATION
                  }
                ]
              : []),
            ...missing
          ]
        }
  projected.set(answer, { images, sources, synthetic, message })
  return message
}

type TurnProjection = {
  rows: readonly NativeChatMessage[]
  sources: NativeChatMarkdownImageSources
  /** Offsets into `rows` and the row drawn there instead. */
  replaced: readonly (readonly [number, NativeChatMessage])[]
}

/** Keyed by a settled turn's first row, so a live update re-projects only turns whose rows changed. */
const turnProjections = new WeakMap<NativeChatMessage, TurnProjection>()

function hasGeneratedPreview(message: NativeChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.blocks.length > 1 &&
    message.blocks.some(isGeneratedImageOperation) &&
    message.blocks.some(isImageRefBlock)
  )
}

function projectTurn(
  rows: readonly NativeChatMessage[],
  turnKey: string,
  sources: NativeChatMarkdownImageSources
): TurnProjection['replaced'] {
  if (!rows.some(hasGeneratedPreview)) {
    return []
  }
  const replaced = new Map<number, NativeChatMessage>()
  const producers = new Map<string | undefined, Segment>()
  const finish = (segment: Segment) => {
    const lastImage = segment.images.at(-1)
    if (lastImage === undefined) {
      return
    }
    const answer = segment.answer === undefined ? undefined : rows[segment.answer]
    const synthetic = answer?.role !== 'assistant'
    const target = synthetic ? lastImage : segment.answer!
    const images = segment.images.flatMap((index) => rows[index]!.blocks.filter(isImageRefBlock))
    for (const index of segment.images) {
      replaced.set(index, withoutGeneratedPreview(rows[index]!))
    }
    replaced.set(target, answerWithImages(rows[target]!, images, sources, synthetic))
  }
  // A call with an app is its own result, shown or not, so no picture attaches to it.
  const foldRows = withoutCardAnswerSteers(
    rows.map((message) => nativeChatTurnFoldRow(message, turnKey, undefined, false, () => true))
  )
  for (const [index, message] of rows.entries()) {
    let segment = producers.get(message.agentId)
    if (!segment) {
      segment = { images: [], answer: undefined }
      producers.set(message.agentId, segment)
    }
    const facts = foldRows[index]!
    if (facts.endsAnswer) {
      finish(segment)
      segment = { images: [], answer: undefined }
      producers.set(message.agentId, segment)
    }
    if (hasGeneratedPreview(message)) {
      segment.images.push(index)
    } else if (
      facts.rendersProse &&
      !facts.outlivesTurn &&
      !facts.explainsTurn &&
      (message.role === 'assistant' || (message.role === 'system' && facts.reportsFailure))
    ) {
      segment.answer = index
    }
  }
  for (const segment of producers.values()) {
    finish(segment)
  }
  return [...replaced]
}

function projects(
  projection: TurnProjection,
  messages: readonly NativeChatMessage[],
  indices: readonly number[],
  sources: NativeChatMarkdownImageSources
): boolean {
  return (
    projection.sources === sources &&
    projection.rows.length === indices.length &&
    indices.every((index, offset) => projection.rows[offset] === messages[index])
  )
}

/** Project completed output into its answer without rewriting the journal or moving viewed inputs. */
export function nativeChatGeneratedImageAnswers(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  settledTurnKeys: ReadonlySet<string>,
  sources: NativeChatMarkdownImageSources
): readonly NativeChatMessage[] {
  const turns = new Map<string, number[]>()
  for (let index = 0; index < messages.length; index++) {
    const turnKey = turnKeys[index]
    if (turnKey === undefined || !settledTurnKeys.has(turnKey)) {
      continue
    }
    const indices = turns.get(turnKey)
    if (indices) {
      indices.push(index)
    } else {
      turns.set(turnKey, [index])
    }
  }
  let result: NativeChatMessage[] | undefined
  for (const [turnKey, indices] of turns) {
    let projection = turnProjections.get(messages[indices[0]!]!)
    if (!projection || !projects(projection, messages, indices, sources)) {
      const rows = indices.map((index) => messages[index]!)
      projection = { rows, sources, replaced: projectTurn(rows, turnKey, sources) }
      turnProjections.set(rows[0]!, projection)
    }
    for (const [offset, message] of projection.replaced) {
      result ??= [...messages]
      result[indices[offset]!] = message
    }
  }
  return result ?? messages
}

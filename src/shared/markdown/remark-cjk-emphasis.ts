import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough'
import type { Event, Resolver, Token } from 'micromark-util-types'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import type { Processor } from 'unified'

const BATCH_SIZE = 1024

// The CJK resolvers walk back through the paragraph for each possible closer.
function batchPairs(resolve: Resolver, marker: Token['type']): Resolver {
  return (events, context) => {
    if (events.length < 2 * BATCH_SIZE) {
      return resolve(events, context)
    }

    const batches: Event[][] = []
    let start = 0
    let opener: Token | undefined
    for (let i = 0; i < events.length; i++) {
      const [kind, token] = events[i]
      if (kind !== 'exit' || token.type !== marker || (!token._open && !token._close)) {
        continue
      }
      if (!opener) {
        if (token._open) {
          opener = token
        }
        continue
      }

      // Matching triples also leave no opener behind. The resolver pairs two markers, then one.
      const size = token.end.offset - token.start.offset
      if (
        !token._close ||
        size > 3 ||
        size !== opener.end.offset - opener.start.offset ||
        context.sliceSerialize(opener) !== context.sliceSerialize(token)
      ) {
        break
      }
      opener = undefined
      if (i + 1 - start >= BATCH_SIZE) {
        batches.push(resolve(events.slice(start, i + 1), context))
        start = i + 1
      }
    }
    if (!start) {
      return resolve(events, context)
    }
    batches.push(resolve(events.slice(start), context))
    // Micromark's parent tokenizer retains the original array across resolution.
    events.length = 0
    for (const batch of batches) {
      for (const event of batch) {
        events.push(event)
      }
    }
    return events
  }
}

export function remarkCjkEmphasis(this: Processor): void {
  remarkCjkFriendly.call(this)
  const text = this.data().micromarkExtensions?.at(-1)?.text
  const attention = text?.[42]
  if (!attention || Array.isArray(attention) || !attention.resolveAll || text?.[95] !== attention) {
    return
  }
  // The tokenizer is shared with other processors. Only wrap this processor's * and _ rules.
  const batched = {
    ...attention,
    resolveAll: batchPairs(attention.resolveAll, 'attentionSequence')
  }
  text[42] = batched
  text[95] = batched
}

/** Lets `~~` open and close beside CJK punctuation, as `**` does. A lone `~` keeps GFM's rule, as it often marks a range. */
export function remarkCjkStrikethrough(this: Processor): void {
  const syntax = gfmStrikethroughCjkFriendly({ singleTilde: false })
  const strikethrough = syntax.text?.[126]
  if (strikethrough && !Array.isArray(strikethrough) && strikethrough.resolveAll) {
    strikethrough.resolveAll = batchPairs(
      strikethrough.resolveAll,
      'strikethroughSequenceTemporary'
    )
  }
  ;(this.data().micromarkExtensions ??= []).push(syntax)
}

// What a room's posts gain after they are sent (reactions, an edit), its search, scheduled posts and
// canvas. A post is named by its message id, a bot's reply by its turn's operation id.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BotGroupThreadName } from './bot-group-record-schema'

export const BOT_GROUP_ROOM_LIMITS = {
  text: 100_000,
  canvas: 200_000,
  search: 50,
  /** Distinct emoji one member or the owner may leave on a post. */
  reactionsPerActor: 12,
  scheduledPerGroup: 50
} as const

export const BOT_GROUP_QUICK_REACTIONS = ['👍', '👎', '❤️', '🎉', '👀', '✅', '🙏', '😂'] as const

/** `id` is null for the owner. */
export const BotGroupActorSchema = lazyZodSchema(() =>
  z.object({ id: z.string().min(1).nullable(), name: z.string() })
)

export const BotGroupPostMarkSchema = lazyZodSchema(() =>
  z.object({
    postId: z.string().min(1),
    reactions: z.array(z.object({ emoji: z.string().min(1), by: z.array(BotGroupActorSchema) })),
    edit: z.object({ text: z.string(), at: z.number() }).optional(),
    /** The thread opened from it, and how many posts and replies that holds. */
    thread: z.object({ threadId: z.string().min(1), replies: z.number() }).optional()
  })
)

export const BotGroupScheduledPostSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    groupId: z.string().min(1),
    threadId: z.string().min(1).optional(),
    author: BotGroupActorSchema,
    text: z.string(),
    dueAt: z.number(),
    /** Why it could not be posted; it stays listed until removed. */
    error: z.string().optional()
  })
)

export const BotGroupSearchHitSchema = lazyZodSchema(() =>
  z.object({
    postId: z.string().min(1),
    threadId: z.string().min(1).optional(),
    threadTitle: z.string().optional(),
    author: BotGroupActorSchema,
    text: z.string(),
    at: z.number()
  })
)

export type BotGroupActor = z.infer<typeof BotGroupActorSchema>
export type BotGroupPostMark = z.infer<typeof BotGroupPostMarkSchema>
export type BotGroupScheduledPost = z.infer<typeof BotGroupScheduledPostSchema>
export type BotGroupSearchHit = z.infer<typeof BotGroupSearchHitSchema>

/** A room's marks by post id, as many as one reply holds; `next` is the `after` of the rest. */
export type BotGroupMarksPage = { marks: BotGroupPostMark[]; next?: string }

export async function readBotGroupMarks(
  readPage: (after: string | undefined) => Promise<BotGroupMarksPage>
): Promise<BotGroupPostMark[]> {
  const marks: BotGroupPostMark[] = []
  let after: string | undefined
  do {
    const page = await readPage(after)
    marks.push(...page.marks)
    after = page.next
  } while (after !== undefined)
  return marks
}

/** The id a post is scheduled under. An attempt that failed may still have been stored, so the same
 *  words for the same time go out again under the id that attempt used. */
export function scheduledPostId(
  last: { key: string; postId: string } | null,
  key: string,
  mint: () => string
): { key: string; postId: string } {
  return last?.key === key ? last : { key, postId: mint() }
}

/** A post as a member reads it, with the id its link and edits use. */
export type BotGroupPostView = {
  postId: string
  author: BotGroupActor
  text: string
  at: number
  images?: { path: string; name: string }[]
  edited?: true
  /** Cut to fit; reading the post by its id gives all of it. */
  shortened?: true
  reactions?: { emoji: string; by: string[] }[]
}

export type BotGroupRoomView = {
  groupId: string
  groupName: string
  threadId?: string
  threads: { threadId: string; title: string }[]
  posts: BotGroupPostView[]
  beforeSequence?: number
}

export type BotGroupCanvas = { path: string; text: string; revision: string | null }

// The owner names the group; a bot's calls act in the room of the chat they come from.
const Place = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1).optional(),
    /** `main` is the original room; absent, a bot's own room and the owner's original one. */
    threadId: z.string().min(1).optional()
  })
)
const PostId = lazyZodSchema(() => z.string().min(1).max(512))
const PostText = lazyZodSchema(() =>
  z.string().trim().min(1, 'Missing text').max(BOT_GROUP_ROOM_LIMITS.text)
)

export const BotGroupMarks = lazyZodSchema(() =>
  /** The last post of the page before. */
  Place.extend({ after: PostId.optional() })
)
export const BotGroupView = lazyZodSchema(() =>
  Place.extend({
    postId: PostId.optional(),
    beforeSequence: z.number().int().positive().optional()
  })
)
export const BotGroupSearch = lazyZodSchema(() =>
  Place.extend({
    query: z.string().trim().min(1, 'Missing search words').max(500),
    limit: z.number().int().positive().max(BOT_GROUP_ROOM_LIMITS.search).optional()
  })
)
export const BotGroupPost = lazyZodSchema(() =>
  Place.extend({
    postId: z.string().uuid(),
    text: PostText,
    newThread: BotGroupThreadName.optional(),
    /** Posts in this post's own thread, starting it if it has none. */
    rootPostId: PostId.optional()
  })
)
export const BotGroupReact = lazyZodSchema(() =>
  Place.extend({ postId: PostId, emoji: z.string().min(1).max(64), remove: z.boolean().optional() })
)
export const BotGroupEditPost = lazyZodSchema(() =>
  Place.extend({ postId: PostId, text: PostText })
)
export const BotGroupSchedule = lazyZodSchema(() =>
  Place.extend({ postId: z.string().uuid(), text: PostText, dueAt: z.number().int().positive() })
)
export const BotGroupScheduled = Place
export const BotGroupUnschedule = lazyZodSchema(() => Place.extend({ postId: PostId }))
export const BotGroupCanvasRead = lazyZodSchema(() =>
  Place.extend({ create: z.boolean().optional() })
)
export const BotGroupCanvasWrite = lazyZodSchema(() =>
  Place.extend({
    text: z.string().max(BOT_GROUP_ROOM_LIMITS.canvas),
    /** The revision this replaces, as a read gave it; a canvas changed since is refused. */
    revision: z.string().min(1).optional(),
    append: z.boolean().optional()
  })
)

/** The calls whose bot caller the host verifies by its chat session. */
export const BOT_GROUP_ROOM_CALLER_METHOD_NAMES = [
  'bots.groups.view',
  'bots.groups.search',
  'bots.groups.post',
  'bots.groups.react',
  'bots.groups.editPost',
  'bots.groups.schedule',
  'bots.groups.scheduled',
  'bots.groups.unschedule',
  'bots.groups.canvas',
  'bots.groups.canvasWrite'
] as const

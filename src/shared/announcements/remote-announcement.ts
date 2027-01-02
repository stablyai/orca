import { z } from 'zod'
import { compareAppVersions, isValidAppVersion } from '../app-lifecycle/identity/app-version'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const announcementSchema = lazyZodSchema(() => {
  const httpsUrl = z.url({ protocol: /^https$/ }).refine((url) => /^https:\/\//i.test(url))
  const text = z.string().trim().min(1)
  const version = z.string().refine(isValidAppVersion)
  const instant = z.iso.datetime({ offset: true })
  return z.object({
    /** Closing a card is remembered by id, so a new id announces again. */
    id: text,
    /** Left out, or newer than this app, the card picks its look from the content it has. */
    design: z.enum(['auto', 'cover', 'corner']).catch('auto'),
    badge: text.optional(),
    title: text,
    body: text.optional(),
    image: httpsUrl.optional(),
    action: z.object({ label: text, url: httpsUrl }).optional(),
    /** The carousel behind "See what's new"; `media` is an mp4, webm, gif or still image. */
    demos: z
      .array(z.object({ title: text, body: text.optional(), media: httpsUrl }))
      .min(1)
      .max(6)
      .optional(),
    /** When the release came out. People who joined later never updated to it. */
    startsAt: instant,
    endsAt: instant.optional(),
    /** The release that has these features. */
    minVersion: version,
    maxVersion: version.optional(),
    platforms: z.array(z.string()).optional()
  })
})

export type RemoteAnnouncement = z.infer<typeof announcementSchema>
/** Null means nothing is published, so the card goes. `retry` is a passing failure and keeps it. */
export type AnnouncementFeedResult = RemoteAnnouncement[] | 'retry' | null
export type AnnouncementDemoSlide = NonNullable<RemoteAnnouncement['demos']>[number]

/** Reads each entry alone: a broken one is left out, as its targeting can't be trusted. */
export function parseAnnouncementFeed(json: unknown): RemoteAnnouncement[] | null {
  const feed = z.object({ announcements: z.array(z.unknown()).max(256) }).safeParse(json)
  return feed.success
    ? feed.data.announcements.flatMap((entry) => {
        const parsed = announcementSchema.safeParse(entry)
        return parsed.success ? [parsed.data] : []
      })
    : null
}

export function isAnnouncementLive(
  announcement: RemoteAnnouncement,
  app: { now: number; version: string; platform: string }
): boolean {
  const { startsAt, endsAt } = announcement
  return (
    matchesAnnouncementAudience(announcement, app) &&
    (!startsAt || Date.parse(startsAt) <= app.now) &&
    (!endsAt || app.now < Date.parse(endsAt))
  )
}

export function matchesAnnouncementAudience(
  announcement: RemoteAnnouncement,
  app: { version: string; platform: string }
): boolean {
  const { minVersion, maxVersion, platforms } = announcement
  return (
    ((!minVersion && !maxVersion) || isValidAppVersion(app.version)) &&
    (!minVersion || compareAppVersions(app.version, minVersion) >= 0) &&
    (!maxVersion || compareAppVersions(app.version, maxVersion) <= 0) &&
    (!platforms || platforms.includes(app.platform))
  )
}

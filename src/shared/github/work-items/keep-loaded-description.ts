import type { GitHubWorkItemDetails } from './work-item-types'

/** A re-read that lost the description keeps the loaded one, and everything else it did read. */
export function keepLoadedDescription(
  details: GitHubWorkItemDetails,
  loaded: GitHubWorkItemDetails | null | undefined
): GitHubWorkItemDetails {
  if (!details.bodyUnavailable || !loaded) {
    return details
  }
  const kept = {
    ...details,
    body: loaded.body,
    bodyImageUrls: loaded.bodyImageUrls,
    bodyUnavailable: loaded.bodyUnavailable
  }
  if (details.item.type !== 'issue') {
    return kept
  }
  // An issue's comments and activity can fail with its description, so an empty list may be a lost one.
  return {
    ...kept,
    comments:
      details.commentsLoaded || details.comments.length > 0 ? details.comments : loaded.comments,
    timelineItems: details.timelineItems?.length ? details.timelineItems : loaded.timelineItems
  }
}

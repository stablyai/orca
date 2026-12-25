import { keepKnownReviewThreads } from '../comments/keep-known-review-threads'
import type { GitHubWorkItemDetails } from './work-item-types'

/** A re-read that lost the description or comments keeps the loaded ones, and all else it read. */
export function keepLoadedDescription(
  details: GitHubWorkItemDetails,
  loaded: GitHubWorkItemDetails | null | undefined
): GitHubWorkItemDetails {
  if (!loaded) {
    return details
  }
  const read = details.item.type === 'pr' ? keepLoadedPRComments(details, loaded) : details
  if (!details.bodyUnavailable) {
    return read
  }
  const kept = {
    ...read,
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

function keepLoadedPRComments(
  details: GitHubWorkItemDetails,
  loaded: GitHubWorkItemDetails
): GitHubWorkItemDetails {
  return details.commentsLoaded === false && loaded.commentsLoaded !== false
    ? { ...details, comments: loaded.comments, commentsLoaded: loaded.commentsLoaded }
    : { ...details, comments: keepKnownReviewThreads(details.comments, loaded.comments) }
}

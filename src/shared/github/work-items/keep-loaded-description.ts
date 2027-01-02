import { keepKnownReviewThreads } from '../comments/keep-known-review-threads'
import type { GitHubWorkItemDetails } from './work-item-types'

/** A re-read that lost the description, comments or reviews keeps the loaded ones, and all else it read. */
export function keepLoadedDescription(
  details: GitHubWorkItemDetails,
  loaded: GitHubWorkItemDetails | null | undefined
): GitHubWorkItemDetails {
  if (!loaded) {
    return details
  }
  const read = details.item.type === 'pr' ? keepLoadedPRDiscussion(details, loaded) : details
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

function keepLoadedPRDiscussion(
  details: GitHubWorkItemDetails,
  loaded: GitHubWorkItemDetails
): GitHubWorkItemDetails {
  const item = keepLoadedPRReviews(details.item, loaded.item)
  const comments = keepKnownReviewThreads(details.comments, loaded.comments)
  if (details.commentsLoaded !== false) {
    return { ...details, item, comments }
  }
  const readIds = new Set(comments.map((comment) => comment.id))
  return {
    ...details,
    item,
    commentsLoaded: loaded.commentsLoaded,
    comments: [...loaded.comments.filter((comment) => !readIds.has(comment.id)), ...comments].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    )
  }
}

/** A limited read leaves out the reviews; a new commit can change them, so only the same one keeps them. */
function keepLoadedPRReviews(
  item: GitHubWorkItemDetails['item'],
  loaded: GitHubWorkItemDetails['item']
): GitHubWorkItemDetails['item'] {
  if (!item.headSha || item.headSha !== loaded.headSha) {
    return item
  }
  return {
    ...item,
    reviewDecision:
      item.reviewDecision === undefined && !item.latestReviews
        ? loaded.reviewDecision
        : item.reviewDecision,
    reviewRequests: item.reviewRequests ?? loaded.reviewRequests,
    latestReviews: item.latestReviews ?? loaded.latestReviews
  }
}

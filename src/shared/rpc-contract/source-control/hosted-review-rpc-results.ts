import type {
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewForBranchReply
} from '../../source-control/hosted-review/hosted-review-contracts'

export type HostedReviewRpcResults = {
  'hostedReview.create': CreateHostedReviewResult
  'hostedReview.createStacked': CreateStackedHostedReviewResult
  /** The outcome only answers a call that sent `reportReadOutcome`. */
  'hostedReview.forBranch': HostedReviewForBranchReply
  'hostedReview.getCreationEligibility': HostedReviewCreationEligibility
}

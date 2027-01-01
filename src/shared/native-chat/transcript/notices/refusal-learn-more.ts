/** The article Claude names in its own account of a refusal. */
export function refusalLearnMoreUrl(report: string | undefined): string | null {
  return /\bLearn more: (https:\/\/\S+)/.exec(report ?? '')?.[1] ?? null
}

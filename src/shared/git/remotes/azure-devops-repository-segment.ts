// Azure DevOps limited-refs clone URLs insert /_full/<repo> or /_optimized/<repo>.
export function azureDevOpsRepositoryAt(
  parts: readonly string[],
  index: number
): string | undefined {
  const segment = parts[index]
  if (segment && /^_(?:full|optimized)$/i.test(segment) && parts.length > index + 1) {
    return parts.length === index + 2 ? parts[index + 1] : undefined
  }
  return segment
}

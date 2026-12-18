export type RetrievalSource = { source: string; excerpt: string }

export function readSources(value: unknown): RetrievalSource[] {
  if (!Array.isArray(value)) return []
  return value.filter((row): row is RetrievalSource =>
    row && typeof row.source === 'string' && typeof row.excerpt === 'string'
    && row.source.length > 0 && row.source.length < 160 && row.excerpt.length <= 900
  ).slice(0, 4)
}

export function tagKey(tag: string) {
  return tag.trim().toLowerCase()
}

export function tagOptions(existing: string[], selected: string[]): string[] {
  const tags = new Map<string, string>()
  for (const tag of [...selected, ...existing]) {
    const key = tagKey(tag)
    if (key && !tags.has(key)) tags.set(key, tag)
  }
  return [...tags.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

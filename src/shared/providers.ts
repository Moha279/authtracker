// Trims and collapses repeated spaces, but keeps the letter case as typed.
export function normalizeProvider(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

// Used to match providers: "OpenAI" and " openai " give the same key.
export function providerKey(name: string): string {
  return normalizeProvider(name).toLowerCase()
}

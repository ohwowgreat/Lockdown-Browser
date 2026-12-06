const MAX_PASTE_TEXT_LENGTH = 4096

export function limitPasteText(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  if (text.length <= MAX_PASTE_TEXT_LENGTH) return text
  const prefix = text.slice(0, MAX_PASTE_TEXT_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, '')
  return `${prefix}…`
}

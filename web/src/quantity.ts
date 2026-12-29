/** One amount as recipes write it: "1 1/2", "1½" or "2,5". */
export const quantityPattern = '(?:(?:\\d+\\s*)?[¼½¾⅐-⅞]|(?:\\d+\\s+)?\\d+\\s*[/⁄]\\s*\\d+|\\d+(?:[.,]\\d+)?)'
export const rangeSeparator = /(?:\s*[-–—]\s*|\s+(?:do|to|bis)\s+)/iu

/** The value of an amount written as a fraction, or null for any other amount. */
export function fractionValue(text: string): number | null {
  const match = /^(?:(\d+)\s+)?(\d+)\s*[/⁄]\s*(\d+)$/.exec(
    text.replace(/[¼½¾⅐-⅞]/u, glyph => ' ' + glyph.normalize('NFKC')).trim())
  if (!match) return null
  const [, whole = '0', numerator, denominator] = match
  return Number(whole) + Number(numerator) / Number(denominator)
}

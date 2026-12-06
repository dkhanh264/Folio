import type { TextWalker } from './text-walker.js'

export function sentenceRanges(
  doc: Document,
  walker: TextWalker,
  fallbackLanguage: string,
  filter: (node: Node) => number,
): Generator<{
  paragraph: number
  language: string
  range: Range
  text: string
}>

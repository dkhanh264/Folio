import { describe, expect, it } from 'vitest'
import {
  cleanSpeechText,
  firstSentenceAt,
  sentenceVisible,
  type ReaderSentence,
} from './sentences'

const prefix = '/6/4[chapter]!/4/2'
const first = `epubcfi(${prefix},/1:2,/1:25)`
const second = `epubcfi(${prefix},/1:26,/1:41)`
const point = (offset: number) => `epubcfi(${prefix}/1:${offset})`
const entries: ReaderSentence[] = [first, second].map((id) => ({
  id,
  index: 1,
  paragraph: 0,
  chapter: 'Chapter',
  language: 'vi',
  text: 'Tiếng Việt.',
}))

describe('EPUB narration positions', () => {
  it('starts with a sentence that already overlaps the opening edge of the page', () => {
    expect(firstSentenceAt(entries, point(20))).toBe(0)
  })

  it('skips a sentence ending at or before the opening edge', () => {
    expect(firstSentenceAt(entries, point(25))).toBe(1)
    expect(firstSentenceAt(entries, point(41))).toBe(-1)
  })

  it('only follows the marks outside the visible range', () => {
    const page = `epubcfi(${prefix},/1:10,/1:26)`
    expect(sentenceVisible(first, page)).toBe(true)
    expect(sentenceVisible(second, page)).toBe(false)
  })

  it('normalizes invisible word hints without losing Vietnamese diacritics', () => {
    expect(cleanSpeechText('  Tiếng\u00ad Việt.\n\u200B  Câu mới. ')).toBe(
      'Tiếng Việt. Câu mới.',
    )
  })
})

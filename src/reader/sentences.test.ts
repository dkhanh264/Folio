import { describe, expect, it, vi } from 'vitest'
import { prepareSentenceBoundaries } from '../../vendor/foliate-js/tts.js'
import {
  cleanSpeechText,
  firstSentenceAt,
  readSectionSentences,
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
  text: 'Tiếng Việt.',
}))

describe('EPUB narration positions', () => {
  it('releases a prefetched chapter when playback stops on older WebViews', async () => {
    const stop = new AbortController()
    const unload = vi.fn()
    const frame = Object.assign(new EventTarget(), {
      style: {},
      sandbox: new Set<string>(),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    })
    const view = {
      book: { sections: [{ load: async () => 'chapter.xhtml', unload }] },
    } as unknown as Parameters<typeof readSectionSentences>[0]
    vi.stubGlobal('document', {
      createElement: () => frame,
      body: { append: () => stop.abort() },
    })
    vi.stubGlobal('AbortSignal', class {})
    try {
      await expect(
        readSectionSentences(view, 0, 'vi', stop.signal),
      ).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(frame.remove).toHaveBeenCalledOnce()
      expect(unload).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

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

  it('keeps a sentence across line breaks, abbreviations and a quoted question', () => {
    const first = 'BS. Mai ở TP. Hồ Chí Minh. '
    const second =
      'Cô hỏi: “Anh đến lúc 07:05 ngày 15.03.2026 không?”\nrồi mở cửa. '
    const third = 'An quay lại.'
    const text = first + second + third
    const prepared = prepareSentenceBoundaries(text, 'vi')
    expect(prepared).toHaveLength(text.length)
    const segmenter = new Intl.Segmenter('vi', { granularity: 'sentence' })
    expect(
      Array.from(segmenter.segment(prepared), ({ index, segment }) =>
        text.slice(index, index + segment.length),
      ),
    ).toEqual([first, second, third])
  })

  it('keeps dotted publishers and their names in a single EPUB range', () => {
    const first = 'N. X. B. Kim Đồng và NXB. Trẻ. '
    const text = first + 'Tái bản năm 2026.'
    const masked = prepareSentenceBoundaries(text, 'vi-VN')
    expect(masked).toHaveLength(text.length)
    const segmenter = new Intl.Segmenter('vi', { granularity: 'sentence' })
    expect(Array.from(segmenter.segment(masked), (s) => s.index)).toEqual([
      0,
      first.length,
    ])
  })
})

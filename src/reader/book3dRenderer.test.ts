import { describe, expect, it } from 'vitest'
import { defaultSettings } from './appearance'
import {
  findBestSnippetOffset,
  fitCover,
  fontFamilyFor,
  matchPositionInPages,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  pageHeightForScreen,
  paginateBlocks,
  resolveHrefMatch,
  wrapRuns,
  type InlineRun,
  type SectionBlocksInput,
} from './book3dRenderer'

const monoMeasure = (text: string, _run: InlineRun, fontSize = 20) =>
  text.length * (fontSize * 0.55)

describe('fitCover', () => {
  it.each([
    [800, 1104, 2140],
    [440, 1370, 1740],
    [1600, 900, 550],
    [640, 960, PAGE_HEIGHT],
  ])(
    'centers %i x %i artwork on a %i high leaf without cropping',
    (width, height, pageHeight) => {
      const { x, y, w, h } = fitCover(width, height, pageHeight)
      expect(x).toBeGreaterThanOrEqual(-0.001)
      expect(y).toBeGreaterThanOrEqual(-0.001)
      expect(x * 2 + w).toBeCloseTo(PAGE_WIDTH)
      expect(y * 2 + h).toBeCloseTo(pageHeight)
      expect(w / h).toBeCloseTo(width / height)
      expect(Math.min(x, y)).toBeCloseTo(0)
    },
  )
})

describe('fontFamilyFor', () => {
  it('maps reader fonts to expected bundled font stacks', () => {
    expect(fontFamilyFor('original')).toContain('Literata Variable')
    expect(fontFamilyFor('literata')).toContain('Literata Variable')
    expect(fontFamilyFor('notoSerif')).toContain('Noto Serif Variable')
    expect(fontFamilyFor('inter')).toContain('Inter Variable')
    expect(fontFamilyFor('beVietnamPro')).toContain('Be Vietnam Pro')
  })
})

describe('wrapRuns', () => {
  it('wraps Vietnamese text and styled runs within maxWidth without overflowing', () => {
    const runs: InlineRun[] = [
      {
        text: 'Mùa lá non ',
        bold: false,
        italic: false,
        code: false,
        link: false,
      },
      {
        text: 'Đà Lạt tháng Ba',
        bold: true,
        italic: true,
        code: false,
        link: false,
      },
      {
        text: ' nắng nhẹ trên triền đồi xanh.',
        bold: false,
        italic: false,
        code: false,
        link: false,
      },
    ]
    const maxWidth = 180
    const lines = wrapRuns(runs, maxWidth, (t, r) => monoMeasure(t, r, 20))
    expect(lines.length).toBeGreaterThan(1)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      expect(line.textWidth).toBeLessThanOrEqual(maxWidth + 0.01)
      expect(line.isLastInParagraph).toBe(i === lines.length - 1)
    }
  })

  it('splits overly long unbroken tokens across lines', () => {
    const runs: InlineRun[] = [
      {
        text: 'supercalifragilisticexpialidocious',
        bold: false,
        italic: false,
        code: false,
        link: false,
      },
    ]
    const maxWidth = 100
    const lines = wrapRuns(runs, maxWidth, (t, r) => monoMeasure(t, r, 20))
    expect(lines.length).toBeGreaterThan(2)
    for (const line of lines) {
      expect(line.textWidth).toBeLessThanOrEqual(maxWidth + 0.01)
    }
  })
})

describe('resolveHrefMatch', () => {
  it('matches encoded hrefs and extracts fragments', () => {
    const sections = [{ id: 'OEBPS/ch 01.xhtml' }, { id: 'OEBPS/ch02.xhtml' }]
    expect(
      resolveHrefMatch('/OEBPS/ch%2001.xhtml#heading_2', sections),
    ).toEqual({
      path: 'OEBPS/ch 01.xhtml',
      fragment: 'heading_2',
      sectionIndex: 0,
    })
    expect(resolveHrefMatch('OEBPS/ch02.xhtml', sections)).toEqual({
      path: 'OEBPS/ch02.xhtml',
      fragment: null,
      sectionIndex: 1,
    })
  })
})

describe('paginateBlocks', () => {
  it('fits tall phone pages without stretching the type or losing text', () => {
    const height = pageHeightForScreen(390, 844)
    expect(PAGE_WIDTH / height).toBeCloseTo(390 / 844, 3)
    expect(pageHeightForScreen(1080, 740)).toBe(PAGE_HEIGHT)
    expect(PAGE_WIDTH / pageHeightForScreen(844, 390, true)).toBeCloseTo(
      844 / 390,
      2,
    )
    const sections: SectionBlocksInput[] = [
      {
        sectionIndex: 0,
        sectionCfi: 'epubcfi(/6/2)',
        chapterLabel: 'Chương 1',
        blocks: [
          {
            kind: 'paragraph',
            anchorIds: [],
            runs: [
              {
                bold: false,
                italic: false,
                code: false,
                link: false,
                text: 'Trên đường về nhà '.repeat(210),
              },
            ],
          },
        ],
      },
    ]
    const pages = (pageHeight: number) =>
      paginateBlocks(
        sections,
        {
          settings: defaultSettings,
          measure: monoMeasure,
          pageHeight,
        },
        'Tập một',
      ).pages
    const standard = pages(PAGE_HEIGHT)
    const phone = pages(height)
    expect(phone.length).toBeLessThan(standard.length)
    const content = (items: typeof phone) =>
      items
        .map((page) => page.pageText)
        .join('')
        .replace(/\s+/g, '')
    expect(content(phone)).toBe(content(standard))
  })

  it('paginates multi-section content and maps section start pages', () => {
    const longSentence = Array.from(
      { length: 45 },
      (_, idx) => `Từ-${idx} hương lá rừng buổi sớm`,
    ).join(' ')
    const sections: SectionBlocksInput[] = [
      {
        sectionIndex: 0,
        sectionCfi: 'epubcfi(/6/2)',
        chapterLabel: 'Chương 1',
        blocks: [
          {
            kind: 'heading',
            level: 1,
            runs: [
              {
                text: 'Chương Một',
                bold: true,
                italic: false,
                code: false,
                link: false,
              },
            ],
            anchorIds: ['ch1'],
          },
          {
            kind: 'paragraph',
            runs: [
              {
                text: longSentence,
                bold: false,
                italic: false,
                code: false,
                link: false,
              },
            ],
            anchorIds: ['p1'],
          },
          {
            kind: 'blockquote',
            runs: [
              {
                text: longSentence,
                bold: false,
                italic: true,
                code: false,
                link: false,
              },
            ],
            anchorIds: [],
          },
        ],
      },
      {
        sectionIndex: 1,
        sectionCfi: 'epubcfi(/6/4)',
        chapterLabel: 'Chương 2',
        blocks: [
          {
            kind: 'listItem',
            marker: '1.',
            runs: [
              {
                text: 'Mục thứ nhất',
                bold: false,
                italic: false,
                code: false,
                link: false,
              },
            ],
            anchorIds: ['item1'],
          },
        ],
      },
    ]

    const result = paginateBlocks(
      sections,
      { settings: defaultSettings, measure: monoMeasure },
      'Tên sách',
    )
    expect(result.pages.length).toBeGreaterThanOrEqual(3)
    expect(result.sectionStartPages.get(0)).toBe(0)
    const ch2Start = result.sectionStartPages.get(1)
    expect(ch2Start).toBeDefined()
    expect(ch2Start!).toBeGreaterThan(0)
    expect(result.pages[0]?.anchorIds.has('ch1')).toBe(true)
    expect(result.pages[ch2Start!]?.anchorIds.has('item1')).toBe(true)
  })

  it('creates a fallback title page when sections have no blocks', () => {
    const result = paginateBlocks(
      [],
      { settings: defaultSettings, measure: monoMeasure },
      'Sổ tay thực vật',
    )
    expect(result.pages).toHaveLength(1)
    expect(result.pages[0]?.chapterLabel).toBe('Sổ tay thực vật')
  })

  it('populates non-bare CFI, snippet, charOffsetInSection, and sectionFraction on pages', () => {
    const longParagraph = Array.from(
      { length: 60 },
      (_, idx) => `Đoạn-${idx} ánh nắng xuyên qua tán lá xanh`,
    ).join(' ')
    const sections: SectionBlocksInput[] = [
      {
        sectionIndex: 0,
        sectionCfi: 'epubcfi(/6/6)',
        chapterLabel: 'Chương 1',
        blocks: [
          {
            kind: 'paragraph',
            runs: [
              {
                text: longParagraph,
                bold: false,
                italic: false,
                code: false,
                link: false,
              },
            ],
            anchorIds: [],
          },
        ],
      },
    ]

    const result = paginateBlocks(
      sections,
      { settings: defaultSettings, measure: monoMeasure },
      'Tên sách',
    )
    expect(result.pages.length).toBeGreaterThanOrEqual(2)
    const first = result.pages[0]!
    const last = result.pages[result.pages.length - 1]!
    expect(first.cfi).toContain('!')
    expect(first.sectionFraction).toBe(0)
    expect(last.sectionFraction).toBe(1)
    expect(first.charOffsetInSection).toBe(0)
    expect(last.charOffsetInSection).toBeGreaterThan(0)
    expect(first.snippet.length).toBeGreaterThan(10)
    expect(last.snippet.length).toBeGreaterThan(10)
  })
})

describe('findBestSnippetOffset', () => {
  it('finds Vietnamese snippet occurrences and selects closest to preferredOffset', () => {
    const haystack =
      'Mở đầu cuốn sổ. Gió chiều thổi nhẹ qua triền đồi Đà Lạt. Đoạn giữa sách. Gió chiều thổi nhẹ qua triền đồi Đà Lạt rất mát.'
    const secondIdx = haystack.lastIndexOf('Gió chiều thổi nhẹ')
    expect(
      findBestSnippetOffset(
        haystack,
        'gió chiều thổi nhẹ qua triền đồi',
        secondIdx - 5,
      ),
    ).toBe(secondIdx)
    expect(
      findBestSnippetOffset(haystack, 'gió chiều thổi nhẹ qua triền đồi', 10),
    ).toBe(haystack.indexOf('Gió chiều thổi nhẹ'))
  })

  it('falls back to shorter prefix when trailing words differ', () => {
    const haystack = 'Một buổi sáng tinh mơ bên dòng sông Hương yên ả.'
    expect(
      findBestSnippetOffset(
        haystack,
        'buổi sáng tinh mơ bên dòng sông Hương nhưng kết thúc khác đi nhiều',
        null,
      ),
    ).toBe(haystack.indexOf('buổi sáng tinh mơ'))
  })
})

describe('matchPositionInPages', () => {
  it('matches exact page by snippet, CFI, or sectionFraction within a multi-page section', () => {
    const sections: SectionBlocksInput[] = [
      {
        sectionIndex: 2,
        sectionCfi: 'epubcfi(/6/6)',
        chapterLabel: 'Chương 2',
        blocks: Array.from({ length: 40 }, (_, i) => ({
          kind: 'paragraph' as const,
          runs: [
            {
              text: Array.from(
                { length: 14 },
                (_, w) => `Đoạn-${i}-từ-${w}-trang-sách`,
              ).join(' '),
              bold: false,
              italic: false,
              code: false,
              link: false,
            },
          ],
          anchorIds: [],
          cfi: `epubcfi(/6/6!/4/${(i + 1) * 2})`,
        })),
      },
    ]

    const { pages, sectionStartPages } = paginateBlocks(
      sections,
      { settings: defaultSettings, measure: monoMeasure },
      'Sách mẫu',
    )
    expect(pages.length).toBeGreaterThanOrEqual(3)
    const targetPage = pages[pages.length - 2]!

    expect(
      matchPositionInPages(
        pages,
        sectionStartPages,
        {
          sectionIndex: 2,
          snippet: targetPage.snippet,
        },
        null,
      ),
    ).toBe(targetPage.index)

    expect(
      matchPositionInPages(
        pages,
        sectionStartPages,
        {
          sectionIndex: 2,
          cfi: targetPage.cfi,
        },
        null,
      ),
    ).toBe(targetPage.index)

    expect(
      matchPositionInPages(
        pages,
        sectionStartPages,
        {
          sectionIndex: 2,
          sectionFraction: 1,
        },
        null,
      ),
    ).toBe(pages[pages.length - 1]!.index)
  })
})

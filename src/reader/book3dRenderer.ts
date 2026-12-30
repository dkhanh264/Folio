import type { BookArtwork } from '../folio/Folio.js'
import type { EPUB, TocItem } from '../../vendor/foliate-js/epub.js'
import {
  compare as compareCfi,
  fromRange as cfiFromRange,
  joinIndir,
} from '../../vendor/foliate-js/epubcfi.js'
import type { ReaderFont, ReaderSettings } from '../ipc.generated'
import { palette } from './appearance'

export const PAGE_WIDTH = 1080
export const PAGE_HEIGHT = 1518

export function fitCover(width: number, height: number, pageHeight: number) {
  const scale = Math.min(PAGE_WIDTH / width, pageHeight / height)
  const w = width * scale
  const h = height * scale
  return { x: (PAGE_WIDTH - w) / 2, y: (pageHeight - h) / 2, w, h }
}

// Reflow phone pages before drawing the texture so type keeps its proportions.
export function pageHeightForScreen(
  width: number,
  height: number,
  phoneLandscape = false,
) {
  if ((width >= 768 && !phoneLandscape) || width <= 0) return PAGE_HEIGHT
  return Math.max(
    phoneLandscape ? 450 : PAGE_HEIGHT,
    Math.min(3000, Math.round((PAGE_WIDTH * height) / width)),
  )
}

export interface InlineRun {
  text: string
  bold: boolean
  italic: boolean
  code: boolean
  link: boolean
}

export type PageBlock =
  | {
      kind: 'heading'
      level: number
      runs: InlineRun[]
      anchorIds: string[]
      cfi?: string | undefined
    }
  | {
      kind: 'paragraph'
      runs: InlineRun[]
      anchorIds: string[]
      indent?: boolean | undefined
      cfi?: string | undefined
    }
  | {
      kind: 'blockquote'
      runs: InlineRun[]
      anchorIds: string[]
      cfi?: string | undefined
    }
  | {
      kind: 'listItem'
      marker: string
      runs: InlineRun[]
      anchorIds: string[]
      cfi?: string | undefined
    }
  | {
      kind: 'image'
      entryName: string
      alt: string
      anchorIds: string[]
      cfi?: string | undefined
    }
  | {
      kind: 'divider'
      anchorIds: string[]
      cfi?: string | undefined
    }

export interface WrappedRunToken {
  text: string
  width: number
  run: InlineRun
}

export interface WrappedRunLine {
  tokens: WrappedRunToken[]
  textWidth: number
  spaceCount: number
  isLastInParagraph: boolean
}

export type PageDrawItem =
  | {
      kind: 'line'
      line: WrappedRunLine
      y: number
      fontSize: number
      lineHeightPx: number
      align: 'left' | 'center'
      blockquote: boolean
      marker?: string | undefined
      justify: boolean
      isHeading: boolean
    }
  | {
      kind: 'image'
      entryName: string
      alt: string
      y: number
      maxWidth: number
      maxHeight: number
    }
  | {
      kind: 'divider'
      y: number
    }

export interface BookPage {
  index: number
  sectionIndex: number
  sectionCfi: string
  cfi: string
  sectionFraction: number
  snippet: string
  pageText: string
  charOffsetInSection: number
  chapterLabel: string
  anchorIds: Set<string>
  items: PageDrawItem[]
}

export interface Book3DTargetPosition {
  cfi?: string | null | undefined
  fraction?: number | null | undefined
  sectionIndex?: number | null | undefined
  sectionFraction?: number | null | undefined
  snippet?: string | null | undefined
}

export interface SectionBlocksInput {
  sectionIndex: number
  sectionCfi: string
  chapterLabel: string
  blocks: PageBlock[]
}

export interface PaginatedBook {
  count: number
  pages: readonly BookPage[]
  sectionStartPages: ReadonlyMap<number, number>
  renderPage: (index: number) => Promise<HTMLCanvasElement>
  resolveHrefToPage: (href: string) => number
  resolveCfiToPage: (cfi: string) => number
  resolveFractionToPage: (fraction: number) => number
  resolvePositionToPage: (position: Book3DTargetPosition) => number
  dispose: () => void
}

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'head',
  'meta',
  'link',
  'title',
  'audio',
  'video',
  'template',
])

const BLOCK_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'blockquote',
  'li',
  'pre',
  'hr',
  'figure',
  'figcaption',
  'table',
  'tr',
])

const CONTAINER_TAGS = new Set([
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'aside',
  'nav',
  'ul',
  'ol',
  'dl',
  'dd',
  'dt',
  'body',
])

const HEADING_SCALE: Record<number, number> = {
  1: 1.56,
  2: 1.36,
  3: 1.2,
  4: 1.1,
  5: 1.04,
  6: 1.0,
}

const PAPER_PALETTES = {
  light: {
    paper: '#fcfaf5',
    paperEdge: '#ebe5d8',
    ink: '#1e1d1b',
    muted: '#69645b',
    rule: '#d8d1c4',
    link: '#2558b8',
    quoteBar: '#b6aa94',
  },
  sepia: {
    paper: '#f6ecd7',
    paperEdge: '#e1cda9',
    ink: '#31271d',
    muted: '#6f5f4e',
    rule: '#cebda0',
    link: '#8a4b26',
    quoteBar: '#b38e5f',
  },
  gray: {
    paper: '#e7e8ea',
    paperEdge: '#d0d3d8',
    ink: '#1f2328',
    muted: '#596069',
    rule: '#c1c5cc',
    link: '#2c5282',
    quoteBar: '#8c94a0',
  },
  dark: {
    paper: '#1b1c20',
    paperEdge: '#111216',
    ink: '#e7e7ec',
    muted: '#9b9ca8',
    rule: '#34363e',
    link: '#8bb8f8',
    quoteBar: '#595c6a',
  },
  black: {
    paper: '#0d0e11',
    paperEdge: '#050507',
    ink: '#e3e4ea',
    muted: '#8f919e',
    rule: '#262830',
    link: '#8bb8f8',
    quoteBar: '#4c4f5c',
  },
} as const

export function fontFamilyFor(font: ReaderFont): string {
  switch (font) {
    case 'original':
      return "'Literata Variable', 'Noto Serif Variable', Georgia, 'Times New Roman', serif"
    case 'literata':
      return "'Literata Variable', Georgia, 'Times New Roman', serif"
    case 'notoSerif':
      return "'Noto Serif Variable', Georgia, 'Times New Roman', serif"
    case 'inter':
      return "'Inter Variable', 'Be Vietnam Pro', system-ui, sans-serif"
    case 'beVietnamPro':
      return "'Be Vietnam Pro', 'Inter Variable', system-ui, sans-serif"
  }
}

function canvasFontSpec(
  run: Pick<InlineRun, 'bold' | 'italic' | 'code'>,
  fontSize: number,
  fontFamily: string,
): string {
  const style = run.italic ? 'italic ' : ''
  const weight = run.bold ? '700 ' : '400 '
  const family = run.code
    ? "ui-monospace, 'Cascadia Mono', Consolas, monospace"
    : fontFamily
  return `${style}${weight}${fontSize}px ${family}`
}

function paperThemeFor(settings: ReaderSettings, isDark: boolean) {
  const active = palette(settings.theme, isDark)
  if (settings.theme === 'system') {
    return active.dark ? PAPER_PALETTES.dark : PAPER_PALETTES.light
  }
  return PAPER_PALETTES[settings.theme]
}

function isExternalRef(raw: string): boolean {
  return /^(?:https?:|data:|mailto:|tel:|javascript:|\/\/)/i.test(raw.trim())
}

export function normalizeSyncText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function cleanInlineText(value: string): string {
  return value.replace(/[\t\r\n\f ]+/g, ' ')
}

function mergeRuns(runs: InlineRun[]): InlineRun[] {
  const merged: InlineRun[] = []
  for (const run of runs) {
    if (!run.text) continue
    const prev = merged[merged.length - 1]
    if (
      prev &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.code === run.code &&
      prev.link === run.link
    ) {
      prev.text += run.text
    } else {
      merged.push({ ...run })
    }
  }
  if (merged.length > 0) {
    const first = merged[0]
    if (first) first.text = first.text.replace(/^\s+/, '')
    const last = merged[merged.length - 1]
    if (last) last.text = last.text.replace(/\s+$/, '')
  }
  return merged.filter((r) => r.text.length > 0)
}

function collectAnchors(el: Element, out: string[]) {
  const id = el.getAttribute('id')?.trim()
  if (id) out.push(id)
  const name = el.getAttribute('name')?.trim()
  if (name && name !== id) out.push(name)
}

function collectInlineRuns(
  node: Node,
  style: Omit<InlineRun, 'text'>,
  anchors: string[],
  out: InlineRun[],
) {
  if (node.nodeType === 3) {
    const text = cleanInlineText(node.textContent ?? '')
    if (text) out.push({ text, ...style })
    return
  }
  if (node.nodeType !== 1) return
  const el = node as Element
  const tag = el.localName.toLowerCase()
  if (SKIP_TAGS.has(tag)) return
  collectAnchors(el, anchors)
  if (tag === 'br') {
    out.push({ text: '\n', ...style })
    return
  }
  const nextStyle: Omit<InlineRun, 'text'> = {
    bold: style.bold || tag === 'strong' || tag === 'b',
    italic: style.italic || tag === 'em' || tag === 'i' || tag === 'cite',
    code: style.code || tag === 'code' || tag === 'kbd' || tag === 'samp',
    link: style.link || (tag === 'a' && el.hasAttribute('href')),
  }
  for (const child of Array.from(el.childNodes)) {
    collectInlineRuns(child, nextStyle, anchors, out)
  }
}

export function extractBlocksFromDocument(
  doc: Document,
  resolveHref: (href: string) => string,
  baseCfi = '',
): PageBlock[] {
  const root = doc.body ?? doc.documentElement
  if (!root) return []
  const blocks: PageBlock[] = []
  let pendingAnchors: string[] = []

  const blockCfi = (node: Node): string | undefined => {
    if (!baseCfi) return undefined
    try {
      const range = doc.createRange()
      if (node.nodeType === 3) {
        range.setStart(node, 0)
        range.collapse(true)
      } else {
        range.selectNodeContents(node)
        range.collapse(true)
      }
      return joinIndir(baseCfi, cfiFromRange(range))
    } catch {
      return joinIndir(baseCfi, 'epubcfi(/4)')
    }
  }

  const flushAnchors = (target: string[]) => {
    if (pendingAnchors.length) {
      target.push(...pendingAnchors)
      pendingAnchors = []
    }
  }

  const pushImage = (el: Element, anchors: string[]) => {
    const src =
      el.getAttribute('src') ??
      el.getAttribute('href') ??
      el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
      ''
    const trimmed = src.trim()
    if (!trimmed || isExternalRef(trimmed)) return
    const entryName = resolveHref(trimmed)
    if (!entryName) return
    const alt = (el.getAttribute('alt') ?? '').trim()
    flushAnchors(anchors)
    blocks.push({
      kind: 'image',
      entryName,
      alt,
      anchorIds: anchors,
      cfi: blockCfi(el),
    })
  }

  const hasBlockDescendant = (el: Element): boolean => {
    for (const child of Array.from(el.children)) {
      const tag = child.localName.toLowerCase()
      if (
        BLOCK_TAGS.has(tag) ||
        tag === 'img' ||
        tag === 'svg' ||
        CONTAINER_TAGS.has(tag)
      ) {
        if (BLOCK_TAGS.has(tag) || tag === 'img' || tag === 'svg') return true
        if (hasBlockDescendant(child)) return true
      }
    }
    return false
  }

  const walk = (
    node: Node,
    listContext?: { ordered: boolean; index: number },
  ) => {
    if (node.nodeType === 3) {
      const text = cleanInlineText(node.textContent ?? '').trim()
      if (text) {
        const anchors: string[] = []
        flushAnchors(anchors)
        blocks.push({
          kind: 'paragraph',
          runs: [
            { text, bold: false, italic: false, code: false, link: false },
          ],
          anchorIds: anchors,
          cfi: blockCfi(node),
        })
      }
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    const tag = el.localName.toLowerCase()
    if (SKIP_TAGS.has(tag)) return
    collectAnchors(el, pendingAnchors)

    if (tag === 'hr') {
      const anchors: string[] = []
      flushAnchors(anchors)
      blocks.push({ kind: 'divider', anchorIds: anchors, cfi: blockCfi(el) })
      return
    }

    if (tag === 'img') {
      const anchors: string[] = []
      pushImage(el, anchors)
      return
    }

    if (tag === 'svg') {
      const img = el.getElementsByTagName('image')[0]
      if (img) {
        const anchors: string[] = []
        pushImage(img, anchors)
      }
      return
    }

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]) || 2
      const anchors: string[] = []
      const runs: InlineRun[] = []
      collectInlineRuns(
        el,
        { bold: true, italic: false, code: false, link: false },
        anchors,
        runs,
      )
      const merged = mergeRuns(runs)
      if (merged.length) {
        flushAnchors(anchors)
        blocks.push({
          kind: 'heading',
          level,
          runs: merged,
          anchorIds: anchors,
          cfi: blockCfi(el),
        })
      }
      return
    }

    if (tag === 'blockquote') {
      const anchors: string[] = []
      const runs: InlineRun[] = []
      collectInlineRuns(
        el,
        { bold: false, italic: true, code: false, link: false },
        anchors,
        runs,
      )
      const merged = mergeRuns(runs)
      if (merged.length) {
        flushAnchors(anchors)
        blocks.push({
          kind: 'blockquote',
          runs: merged,
          anchorIds: anchors,
          cfi: blockCfi(el),
        })
      }
      return
    }

    if (tag === 'li') {
      const anchors: string[] = []
      const runs: InlineRun[] = []
      collectInlineRuns(
        el,
        { bold: false, italic: false, code: false, link: false },
        anchors,
        runs,
      )
      const merged = mergeRuns(runs)
      if (merged.length) {
        flushAnchors(anchors)
        const marker = listContext?.ordered ? `${listContext.index}.` : '•'
        blocks.push({
          kind: 'listItem',
          marker,
          runs: merged,
          anchorIds: anchors,
          cfi: blockCfi(el),
        })
      }
      return
    }

    if (tag === 'ul' || tag === 'ol') {
      let itemIndex = 0
      for (const child of Array.from(el.children)) {
        const childTag = child.localName.toLowerCase()
        if (childTag === 'li') {
          itemIndex += 1
          walk(child, { ordered: tag === 'ol', index: itemIndex })
        } else {
          walk(child, listContext)
        }
      }
      return
    }

    if (tag === 'p' || tag === 'pre' || tag === 'figcaption') {
      const imgs = Array.from(el.querySelectorAll('img'))
      for (const img of imgs) {
        const anchors: string[] = []
        collectAnchors(img, anchors)
        pushImage(img, anchors)
      }
      const anchors: string[] = []
      const runs: InlineRun[] = []
      collectInlineRuns(
        el,
        { bold: false, italic: false, code: tag === 'pre', link: false },
        anchors,
        runs,
      )
      const merged = mergeRuns(runs)
      if (merged.length) {
        flushAnchors(anchors)
        blocks.push({
          kind: 'paragraph',
          runs: merged,
          anchorIds: anchors,
          indent: tag === 'p',
          cfi: blockCfi(el),
        })
      }
      return
    }

    if (CONTAINER_TAGS.has(tag) || tag === 'figure') {
      if (hasBlockDescendant(el)) {
        for (const child of Array.from(el.childNodes)) {
          walk(child, listContext)
        }
      } else {
        const anchors: string[] = []
        const runs: InlineRun[] = []
        collectInlineRuns(
          el,
          { bold: false, italic: false, code: false, link: false },
          anchors,
          runs,
        )
        const merged = mergeRuns(runs)
        if (merged.length) {
          flushAnchors(anchors)
          blocks.push({
            kind: 'paragraph',
            runs: merged,
            anchorIds: anchors,
            cfi: blockCfi(el),
          })
        }
      }
      return
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child, listContext)
    }
  }

  walk(root)
  if (pendingAnchors.length && blocks.length > 0) {
    const last = blocks[blocks.length - 1]
    if (last) last.anchorIds.push(...pendingAnchors)
  }
  return blocks
}

export function wrapRuns(
  runs: readonly InlineRun[],
  maxWidth: number,
  measure: (text: string, run: InlineRun) => number,
): WrappedRunLine[] {
  const safeMax = Math.max(40, maxWidth)
  const lines: WrappedRunLine[] = []
  let tokens: WrappedRunToken[] = []
  let lineWidth = 0

  const trimTrailingSpace = () => {
    while (tokens.length > 0) {
      const last = tokens[tokens.length - 1]
      if (!last || last.text.trim().length > 0) break
      tokens.pop()
      lineWidth -= last.width
    }
  }

  const pushLine = (isLast: boolean) => {
    trimTrailingSpace()
    if (!tokens.length && !isLast) return
    let textWidth = 0
    let spaceCount = 0
    for (const token of tokens) {
      textWidth += token.width
      if (token.text === ' ') spaceCount += 1
    }
    lines.push({
      tokens,
      textWidth,
      spaceCount,
      isLastInParagraph: isLast,
    })
    tokens = []
    lineWidth = 0
  }

  const splitLongWord = (word: string, run: InlineRun) => {
    let chunk = ''
    for (const ch of Array.from(word)) {
      const next = chunk + ch
      const w = measure(next, run)
      if (chunk && lineWidth + w > safeMax) {
        const chunkWidth = measure(chunk, run)
        tokens.push({ text: chunk, width: chunkWidth, run })
        lineWidth += chunkWidth
        pushLine(false)
        chunk = ch
      } else {
        chunk = next
      }
    }
    if (chunk) {
      const w = measure(chunk, run)
      tokens.push({ text: chunk, width: w, run })
      lineWidth += w
    }
  }

  for (const run of runs) {
    const segments = run.text.split(/(\n)/)
    for (const seg of segments) {
      if (seg === '\n') {
        pushLine(false)
        continue
      }
      const parts = seg.split(/( +)/)
      for (const part of parts) {
        if (!part) continue
        if (/^ +$/.test(part)) {
          if (tokens.length === 0) continue
          const prev = tokens[tokens.length - 1]
          if (prev && prev.text === ' ') continue
          const spaceW = measure(' ', run)
          if (lineWidth + spaceW <= safeMax) {
            tokens.push({ text: ' ', width: spaceW, run })
            lineWidth += spaceW
          } else {
            pushLine(false)
          }
          continue
        }
        const wordW = measure(part, run)
        if (lineWidth + wordW <= safeMax) {
          tokens.push({ text: part, width: wordW, run })
          lineWidth += wordW
        } else if (wordW <= safeMax) {
          pushLine(false)
          tokens.push({ text: part, width: wordW, run })
          lineWidth += wordW
        } else {
          if (tokens.length > 0) pushLine(false)
          splitLongWord(part, run)
        }
      }
    }
  }

  trimTrailingSpace()
  if (tokens.length > 0 || lines.length === 0) {
    pushLine(true)
  } else {
    const last = lines[lines.length - 1]
    if (last) last.isLastInParagraph = true
  }
  return lines
}

export function resolveHrefMatch(
  href: string,
  sections: readonly { id: string }[],
): { path: string; fragment: string | null; sectionIndex: number } {
  const [rawPath = '', rawFragment] = href.split('#')
  let path: string
  try {
    path = decodeURI(rawPath)
  } catch {
    path = rawPath
  }
  const normalized = path.replace(/^\//, '')
  const sectionIndex = sections.findIndex((s) => s.id === normalized)
  return {
    path: normalized,
    fragment: rawFragment ? decodeURIComponent(rawFragment) : null,
    sectionIndex,
  }
}

export interface LayoutMetrics {
  settings: ReaderSettings
  pageHeight?: number
  measure: (text: string, run: InlineRun, fontSize: number) => number
}

interface PaginationState {
  pages: BookPage[]
  sectionStartPages: Map<number, number>
  settings: ReaderSettings
  measure: (text: string, run: InlineRun, fontSize: number) => number
  pageHeight: number
  outerMargin: number
  innerMargin: number
  baseFontSize: number
  bodyLineHeight: number
  topY: number
  bottomY: number
}

function createPaginationState({
  settings,
  measure,
  pageHeight = PAGE_HEIGHT,
}: LayoutMetrics): PaginationState {
  const outerMargin = Math.round(52 + settings.margin * 1.15)
  const innerMargin = outerMargin + 26
  const baseFontSize = Math.round(settings.fontSize * 2.1)
  const bodyLineHeight = Math.round(baseFontSize * settings.lineHeight)
  return {
    pages: [],
    sectionStartPages: new Map<number, number>(),
    settings,
    measure,
    pageHeight,
    outerMargin,
    innerMargin,
    baseFontSize,
    bodyLineHeight,
    topY: 128,
    bottomY: pageHeight - 108,
  }
}

interface SectionPaginator {
  nextBlock: () => boolean
  finalize: () => void
}

function createSectionPaginator(
  state: PaginationState,
  section: SectionBlocksInput,
): SectionPaginator | null {
  if (!section.blocks.length) return null
  const {
    pages,
    sectionStartPages,
    settings,
    measure,
    outerMargin,
    innerMargin,
    baseFontSize,
    bodyLineHeight,
    topY,
    bottomY,
  } = state
  const contentWidth = PAGE_WIDTH - (outerMargin + innerMargin)
  const createPage = (): BookPage => ({
    index: pages.length,
    sectionIndex: section.sectionIndex,
    sectionCfi: section.sectionCfi,
    cfi: section.sectionCfi ? joinIndir(section.sectionCfi, 'epubcfi(/4)') : '',
    sectionFraction: 0,
    snippet: '',
    pageText: '',
    charOffsetInSection: 0,
    chapterLabel: section.chapterLabel,
    anchorIds: new Set<string>(),
    items: [],
  })

  const sectionPageStart = pages.length
  let current = createPage()
  pages.push(current)
  sectionStartPages.set(section.sectionIndex, current.index)
  let y = topY
  const defaultSectionCfi = section.sectionCfi
    ? joinIndir(section.sectionCfi, 'epubcfi(/4)')
    : ''

  const markBlockOnPage = (block: PageBlock) => {
    if (block.cfi && current.cfi === defaultSectionCfi) {
      current.cfi = block.cfi
    }
  }

  const nextPage = () => {
    current = createPage()
    pages.push(current)
    y = topY
  }

  let blockIdx = 0
  const nextBlock = (): boolean => {
    if (blockIdx >= section.blocks.length) return false
    const block = section.blocks[blockIdx++]
    if (!block) return blockIdx < section.blocks.length

    if (block.kind === 'divider') {
      if (y + 38 > bottomY) nextPage()
      markBlockOnPage(block)
      for (const id of block.anchorIds) current.anchorIds.add(id)
      y += 16
      current.items.push({ kind: 'divider', y })
      y += 26
      return blockIdx < section.blocks.length
    }

    if (block.kind === 'image') {
      const remaining = bottomY - y
      const imgBoxH = Math.min(620, Math.max(260, bottomY - topY - 40))
      if (remaining < 240 && current.items.length > 0) {
        nextPage()
      }
      markBlockOnPage(block)
      const availH = Math.min(imgBoxH, bottomY - y - 16)
      for (const id of block.anchorIds) current.anchorIds.add(id)
      current.items.push({
        kind: 'image',
        entryName: block.entryName,
        alt: block.alt,
        y: y + 8,
        maxWidth: contentWidth,
        maxHeight: Math.max(140, availH),
      })
      y += Math.max(160, availH) + 20
      return blockIdx < section.blocks.length
    }

    if (block.kind === 'heading') {
      const scale = HEADING_SCALE[block.level] ?? 1.15
      const fontSize = Math.round(baseFontSize * scale)
      const lh = Math.round(fontSize * 1.32)
      const lines = wrapRuns(block.runs, contentWidth, (txt, run) =>
        measure(txt, run, fontSize),
      )
      const topGap = current.items.length > 0 ? Math.round(lh * 0.45) : 0
      const neededWithNext = topGap + lines.length * lh + bodyLineHeight * 1.4
      if (y + neededWithNext > bottomY && current.items.length > 0) {
        nextPage()
      } else {
        y += topGap
      }
      for (const id of block.anchorIds) current.anchorIds.add(id)
      for (const line of lines) {
        if (y + lh > bottomY && current.items.length > 0) nextPage()
        markBlockOnPage(block)
        current.items.push({
          kind: 'line',
          line,
          y,
          fontSize,
          lineHeightPx: lh,
          align: block.level <= 2 ? 'center' : 'left',
          blockquote: false,
          justify: false,
          isHeading: true,
        })
        y += lh
      }
      y += Math.round(fontSize * 0.48)
      return blockIdx < section.blocks.length
    }

    const isQuote = block.kind === 'blockquote'
    const isList = block.kind === 'listItem'
    const fontSize = isQuote ? Math.round(baseFontSize * 0.94) : baseFontSize
    const lh = Math.round(fontSize * settings.lineHeight)
    const indentInset = isQuote ? 38 : isList ? 44 : 0
    const lines = wrapRuns(block.runs, contentWidth - indentInset, (txt, run) =>
      measure(txt, run, fontSize),
    )

    let anchored = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line) continue
      if (y + lh > bottomY && current.items.length > 0) {
        nextPage()
      }
      markBlockOnPage(block)
      if (!anchored) {
        for (const id of block.anchorIds) current.anchorIds.add(id)
        anchored = true
      }
      current.items.push({
        kind: 'line',
        line,
        y,
        fontSize,
        lineHeightPx: lh,
        align: 'left',
        blockquote: isQuote,
        marker: isList && i === 0 ? block.marker : undefined,
        justify: !isQuote && !isList && settings.justify,
        isHeading: false,
      })
      y += lh
    }
    y += Math.round(lh * (isList ? 0.25 : 0.45))
    return blockIdx < section.blocks.length
  }

  const finalize = () => {
    const sectionPageCount = pages.length - sectionPageStart
    let sectionCharCursor = 0
    for (let offset = 0; offset < sectionPageCount; offset++) {
      const page = pages[sectionPageStart + offset]
      if (!page) continue
      const textParts: string[] = []
      for (const item of page.items) {
        if (item.kind === 'line') {
          textParts.push(item.line.tokens.map((t) => t.text).join(''))
        }
      }
      const pageText = normalizeSyncText(textParts.join(' '))
      page.pageText = pageText
      page.snippet = pageText.slice(0, 80).trim()
      page.charOffsetInSection = sectionCharCursor
      page.sectionFraction =
        sectionPageCount <= 1 ? 0 : offset / (sectionPageCount - 1)
      if (pageText.length > 0) {
        sectionCharCursor += pageText.length + 1
      }
    }
  }

  return { nextBlock, finalize }
}

function finalizePagination(
  state: PaginationState,
  fallbackTitle: string,
): {
  pages: BookPage[]
  sectionStartPages: Map<number, number>
} {
  const { pages, sectionStartPages, baseFontSize, pageHeight, measure } = state
  if (pages.length === 0) {
    pages.push({
      index: 0,
      sectionIndex: 0,
      sectionCfi: '',
      cfi: '',
      sectionFraction: 0,
      snippet: normalizeSyncText(fallbackTitle).slice(0, 80),
      pageText: normalizeSyncText(fallbackTitle),
      charOffsetInSection: 0,
      chapterLabel: fallbackTitle,
      anchorIds: new Set(),
      items: [
        {
          kind: 'line',
          line: {
            tokens: [
              {
                text: fallbackTitle,
                width: measure(
                  fallbackTitle,
                  {
                    bold: true,
                    italic: false,
                    code: false,
                    link: false,
                    text: fallbackTitle,
                  },
                  Math.round(baseFontSize * 1.4),
                ),
                run: {
                  text: fallbackTitle,
                  bold: true,
                  italic: false,
                  code: false,
                  link: false,
                },
              },
            ],
            textWidth: 0,
            spaceCount: 0,
            isLastInParagraph: true,
          },
          y: Math.round(pageHeight * 0.42),
          fontSize: Math.round(baseFontSize * 1.4),
          lineHeightPx: Math.round(baseFontSize * 1.8),
          align: 'center',
          blockquote: false,
          justify: false,
          isHeading: true,
        },
      ],
    })
  }
  return { pages, sectionStartPages }
}

export function paginateBlocks(
  sections: readonly SectionBlocksInput[],
  metrics: LayoutMetrics,
  fallbackTitle: string,
): {
  pages: BookPage[]
  sectionStartPages: Map<number, number>
} {
  const state = createPaginationState(metrics)
  for (const section of sections) {
    const paginator = createSectionPaginator(state, section)
    if (!paginator) continue
    while (paginator.nextBlock()) {
      // synchronous pagination
    }
    paginator.finalize()
  }
  return finalizePagination(state, fallbackTitle)
}

function buildTocMap(toc: readonly TocItem[] | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!toc) return map
  const visit = (items: readonly TocItem[]) => {
    for (const item of items) {
      if (item.href && item.label) {
        const [path = ''] = item.href.split('#')
        const decoded = decodeURI(path).replace(/^\//, '')
        if (decoded && !map.has(decoded)) {
          map.set(decoded, item.label.trim())
        }
      }
      if (item.subitems?.length) visit(item.subitems)
    }
  }
  visit(toc)
  return map
}

function yieldFrame(preferRaf = false): Promise<void> {
  if (
    preferRaf &&
    typeof requestAnimationFrame === 'function' &&
    (typeof document === 'undefined' || document.visibilityState !== 'hidden')
  ) {
    return new Promise((resolve) => {
      let settled = false
      let rafId = 0
      const timerId = setTimeout(() => {
        if (settled) return
        settled = true
        if (rafId) cancelAnimationFrame(rafId)
        resolve()
      }, 34)
      rafId = requestAnimationFrame(() => {
        if (settled) return
        settled = true
        clearTimeout(timerId)
        resolve()
      })
    })
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

async function ensureFontsReady(font: ReaderFont): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return
  const family = fontFamilyFor(font)
  try {
    await Promise.allSettled([
      document.fonts.load(`400 32px ${family}`),
      document.fonts.load(`700 32px ${family}`),
      document.fonts.load(`italic 400 32px ${family}`),
    ])
  } catch {
    // Ignore font preloading errors and use fallback fonts
  }
}

export async function extractEpubArtwork(
  book: EPUB,
  front: string,
  title: string,
): Promise<BookArtwork | null> {
  let back: Blob | null = null
  const manifest = book.resources?.manifest ?? []
  const backRe =
    /(?:back[-_ ]?cover|cover[-_ ]?back|rear[-_ ]?cover|bia[-_ ]?sau)/i
  const backCandidate = manifest.find(
    (item) =>
      item.mediaType?.startsWith('image/') &&
      backRe.test(`${item.id} ${item.href}`),
  )
  if (backCandidate && book.loadBlob) {
    back = await book
      .loadBlob(backCandidate.href, backCandidate.mediaType)
      .catch(() => null)
  }
  return { front, back, title }
}

const MAX_CACHED_BOOKS = 3
const extractedSectionsCache = new Map<string, SectionBlocksInput[]>()
const paginatedLayoutCache = new Map<
  string,
  { pages: BookPage[]; sectionStartPages: Map<number, number> }
>()

function lruGet<T>(cache: Map<string, T>, key: string): T | undefined {
  const hit = cache.get(key)
  if (hit === undefined) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function lruSet<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) cache.delete(key)
  else if (cache.size >= MAX_CACHED_BOOKS) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

export async function paginateEpub(
  book: EPUB,
  options: {
    bookId?: string | undefined
    title: string
    settings: ReaderSettings
    isDark: boolean
    pageHeight?: number
    smoothYield?: boolean | undefined
    signal?: AbortSignal | undefined
  },
): Promise<PaginatedBook> {
  const {
    bookId,
    title,
    settings,
    isDark,
    signal,
    smoothYield = false,
    pageHeight = PAGE_HEIGHT,
  } = options
  await ensureFontsReady(settings.font)
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const firstSectionId = book.sections[0]?.id ?? ''
  const lastSectionId = book.sections[book.sections.length - 1]?.id ?? ''
  const sectionsKey = bookId
    ? `${bookId}:${book.sections.length}:${firstSectionId}:${lastSectionId}`
    : null
  const layoutKey = sectionsKey
    ? `${sectionsKey}:${settings.font}:${settings.fontSize}:${settings.lineHeight}:${settings.margin}:${settings.justify}:${pageHeight}`
    : null

  const fontFamily = fontFamilyFor(settings.font)
  let pages: BookPage[]
  let sectionStartPages: Map<number, number>
  const cachedLayout = layoutKey
    ? lruGet(paginatedLayoutCache, layoutKey)
    : undefined

  if (cachedLayout) {
    pages = cachedLayout.pages
    sectionStartPages = cachedLayout.sectionStartPages
  } else {
    const measureCanvas = document.createElement('canvas')
    measureCanvas.width = 16
    measureCanvas.height = 16
    const measureCtx = measureCanvas.getContext('2d')
    if (!measureCtx) throw new Error('2D Canvas context unavailable')

    let lastFontSpec = ''
    const widthCaches = new Map<string, Map<string, number>>()
    const measure = (
      text: string,
      run: InlineRun,
      fontSize: number,
    ): number => {
      const spec = canvasFontSpec(run, fontSize, fontFamily)
      let fontCache = widthCaches.get(spec)
      if (fontCache) {
        const cached = fontCache.get(text)
        if (cached !== undefined) return cached
      } else {
        fontCache = new Map<string, number>()
        widthCaches.set(spec, fontCache)
      }
      if (spec !== lastFontSpec) {
        measureCtx.font = spec
        lastFontSpec = spec
      }
      const width = measureCtx.measureText(text).width
      if (fontCache.size < 8192) fontCache.set(text, width)
      return width
    }

    const budgetMs = smoothYield ? 5 : 14
    let extractedSections = sectionsKey
      ? lruGet(extractedSectionsCache, sectionsKey)
      : undefined

    if (!extractedSections) {
      const tocMap = buildTocMap(book.toc)
      const linearIndices = book.sections
        .map((section, index) => ({ section, index }))
        .filter(({ section }) => section.linear !== 'no')
      const targets = linearIndices.length
        ? linearIndices
        : book.sections.map((section, index) => ({ section, index }))

      let sliceStart = performance.now()
      extractedSections = []
      let activeLabel = title
      const batchSize = 6
      for (let start = 0; start < targets.length; start += batchSize) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const batch = targets.slice(start, start + batchSize)
        const docs = await Promise.all(
          batch.map((target) =>
            target.section.createDocument
              ? target.section.createDocument().catch(() => null)
              : Promise.resolve(null),
          ),
        )
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        for (let j = 0; j < batch.length; j++) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          if (performance.now() - sliceStart >= budgetMs) {
            await yieldFrame(smoothYield)
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
            sliceStart = performance.now()
          }
          const target = batch[j]
          if (!target) continue
          const { section, index } = target
          const tocLabel = tocMap.get(section.id)
          if (tocLabel) activeLabel = tocLabel
          const doc = docs[j]
          if (!doc) continue
          const resolver = (href: string) =>
            section.resolveHref ? section.resolveHref(href) : href
          const blocks = extractBlocksFromDocument(
            doc,
            resolver,
            section.cfi ?? '',
          )
          if (!blocks.length) continue
          extractedSections.push({
            sectionIndex: index,
            sectionCfi: section.cfi ?? '',
            chapterLabel: activeLabel,
            blocks,
          })
        }
      }
      if (sectionsKey) {
        lruSet(extractedSectionsCache, sectionsKey, extractedSections)
      }
    }

    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const paginationState = createPaginationState({
      settings,
      measure,
      pageHeight,
    })
    let sliceStart = performance.now()
    for (let s = 0; s < extractedSections.length; s++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const section = extractedSections[s]
      if (!section) continue
      const paginator = createSectionPaginator(paginationState, section)
      if (!paginator) continue
      let processed = 0
      while (paginator.nextBlock()) {
        processed++
        if (
          processed % 24 === 0 &&
          performance.now() - sliceStart >= budgetMs
        ) {
          await yieldFrame(smoothYield)
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          sliceStart = performance.now()
        }
      }
      paginator.finalize()
      if (
        s + 1 < extractedSections.length &&
        performance.now() - sliceStart >= budgetMs
      ) {
        await yieldFrame(smoothYield)
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        sliceStart = performance.now()
      }
    }
    const finalized = finalizePagination(paginationState, title)
    pages = finalized.pages
    sectionStartPages = finalized.sectionStartPages
    if (layoutKey) {
      lruSet(paginatedLayoutCache, layoutKey, { pages, sectionStartPages })
    }
  }

  const imageCache = new Map<string, Promise<HTMLImageElement | null>>()
  const objectUrls: string[] = []
  let disposed = false

  const loadImage = (entryName: string): Promise<HTMLImageElement | null> => {
    if (disposed || !book.loadBlob) return Promise.resolve(null)
    const cached = imageCache.get(entryName)
    if (cached) return cached
    const promise = (async () => {
      try {
        const blob = await book.loadBlob?.(entryName)
        if (!blob || disposed) return null
        const url = URL.createObjectURL(blob)
        objectUrls.push(url)
        const img = new Image()
        img.src = url
        await img.decode()
        return img
      } catch {
        return null
      }
    })()
    if (imageCache.size > 48) {
      const oldest = imageCache.keys().next().value
      if (oldest !== undefined) imageCache.delete(oldest)
    }
    imageCache.set(entryName, promise)
    return promise
  }

  const outerMargin = Math.round(52 + settings.margin * 1.15)
  const innerMargin = outerMargin + 26
  const colors = paperThemeFor(settings, isDark)

  const renderPage = async (rawIndex: number): Promise<HTMLCanvasElement> => {
    const pageIndex = Math.max(0, Math.min(pages.length - 1, rawIndex))
    const page = pages[pageIndex]
    const canvas = document.createElement('canvas')
    canvas.width = PAGE_WIDTH
    canvas.height = pageHeight
    const ctx = canvas.getContext('2d')
    if (!ctx || !page) return canvas

    const isRightPage = pageIndex % 2 === 1
    const leftMargin = isRightPage ? innerMargin : outerMargin
    const rightMargin = isRightPage ? outerMargin : innerMargin
    const contentWidth = PAGE_WIDTH - leftMargin - rightMargin

    // Paper background + subtle warm texture & gutter shading
    const bgGrad = ctx.createRadialGradient(
      PAGE_WIDTH * 0.5,
      pageHeight * 0.45,
      120,
      PAGE_WIDTH * 0.5,
      pageHeight * 0.5,
      pageHeight * 0.72,
    )
    bgGrad.addColorStop(0, colors.paper)
    bgGrad.addColorStop(0.84, colors.paper)
    bgGrad.addColorStop(1, colors.paperEdge)
    ctx.fillStyle = bgGrad
    ctx.fillRect(0, 0, PAGE_WIDTH, pageHeight)

    const gutterGrad = isRightPage
      ? ctx.createLinearGradient(0, 0, 88, 0)
      : ctx.createLinearGradient(PAGE_WIDTH, 0, PAGE_WIDTH - 88, 0)
    gutterGrad.addColorStop(0, 'rgba(32, 16, 4, 0.14)')
    gutterGrad.addColorStop(0.45, 'rgba(32, 16, 4, 0.04)')
    gutterGrad.addColorStop(1, 'rgba(32, 16, 4, 0)')
    ctx.fillStyle = gutterGrad
    ctx.fillRect(isRightPage ? 0 : PAGE_WIDTH - 88, 0, 88, pageHeight)

    // A standalone front cover fills the leaf without asymmetric text margins.
    const first = page.items[0]
    if (pageIndex === 0 && page.items.length === 1 && first?.kind === 'image') {
      const img = await loadImage(first.entryName)
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const { x, y, w, h } = fitCover(
          img.naturalWidth,
          img.naturalHeight,
          pageHeight,
        )
        ctx.drawImage(img, x, y, w, h)
        return canvas
      }
    }

    // Running header & footer
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = colors.muted
    ctx.font = `500 22px ${fontFamily}`
    ctx.textAlign = isRightPage ? 'right' : 'left'
    const headerText = isRightPage ? page.chapterLabel : title
    const headerX = isRightPage ? PAGE_WIDTH - rightMargin : leftMargin
    if (headerText) {
      ctx.fillText(headerText, headerX, 72, contentWidth)
    }
    ctx.strokeStyle = colors.rule
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(leftMargin, 90)
    ctx.lineTo(PAGE_WIDTH - rightMargin, 90)
    ctx.stroke()

    ctx.font = `500 23px ${fontFamily}`
    ctx.textAlign = 'center'
    ctx.fillStyle = colors.muted
    ctx.fillText(String(pageIndex + 1), PAGE_WIDTH / 2, pageHeight - 52)

    // Page content
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'

    for (const item of page.items) {
      if (item.kind === 'divider') {
        ctx.strokeStyle = colors.rule
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(PAGE_WIDTH / 2 - 72, item.y + 8)
        ctx.lineTo(PAGE_WIDTH / 2 + 72, item.y + 8)
        ctx.stroke()
        continue
      }

      if (item.kind === 'image') {
        const img = await loadImage(item.entryName)
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const scale = Math.min(
            item.maxWidth / img.naturalWidth,
            item.maxHeight / img.naturalHeight,
            1.6,
          )
          const drawW = img.naturalWidth * scale
          const drawH = img.naturalHeight * scale
          const drawX = leftMargin + (contentWidth - drawW) / 2
          const drawY = item.y + (item.maxHeight - drawH) / 2
          ctx.drawImage(img, drawX, drawY, drawW, drawH)
        }
        continue
      }

      const { line, y, fontSize, align, blockquote, marker, justify } = item
      const inset = blockquote ? 38 : marker ? 44 : 0
      const availWidth = contentWidth - inset

      if (blockquote) {
        ctx.fillStyle = colors.quoteBar
        ctx.fillRect(leftMargin + 12, y + 4, 4, item.lineHeightPx - 8)
      }

      if (marker) {
        ctx.fillStyle = colors.muted
        ctx.font = `600 ${fontSize}px ${fontFamily}`
        ctx.textAlign = 'left'
        ctx.fillText(marker, leftMargin + 8, y)
      }

      let cursorX =
        align === 'center'
          ? leftMargin + inset + Math.max(0, (availWidth - line.textWidth) / 2)
          : leftMargin + inset

      const extraSpace =
        justify &&
        align === 'left' &&
        !line.isLastInParagraph &&
        line.spaceCount > 0 &&
        availWidth > line.textWidth
          ? Math.min(
              fontSize * 0.75,
              (availWidth - line.textWidth) / line.spaceCount,
            )
          : 0

      for (const token of line.tokens) {
        if (token.text === ' ') {
          cursorX += token.width + extraSpace
          continue
        }
        ctx.font = canvasFontSpec(token.run, fontSize, fontFamily)
        ctx.fillStyle = token.run.link ? colors.link : colors.ink
        ctx.fillText(token.text, cursorX, y)
        cursorX += token.width
      }
    }

    return canvas
  }

  const resolveHrefToPage = (href: string): number => {
    const match = resolveHrefMatch(href, book.sections)
    let sectionIndex = match.sectionIndex
    if (sectionIndex < 0 && book.resolveHref) {
      const resolved = book.resolveHref(href)
      if (resolved) sectionIndex = resolved.index
    }
    if (sectionIndex < 0) return 0
    if (match.fragment) {
      const found = pages.find(
        (p) =>
          p.sectionIndex === sectionIndex && p.anchorIds.has(match.fragment!),
      )
      if (found) return found.index
    }
    return sectionStartPages.get(sectionIndex) ?? 0
  }

  const resolveCfiToPage = (cfi: string): number => {
    if (!cfi) return 0
    if (book.resolveCFI) {
      try {
        const resolved = book.resolveCFI(cfi)
        if (resolved && resolved.index >= 0) {
          const direct = sectionStartPages.get(resolved.index)
          if (direct !== undefined) return direct
          const nearest = pages.find((p) => p.sectionIndex >= resolved.index)
          if (nearest) return nearest.index
        }
      } catch {
        // Fallback below
      }
    }
    const exact = pages.find((p) => p.sectionCfi === cfi)
    return exact?.index ?? 0
  }

  const resolveFractionToPage = (fraction: number): number => {
    const clamped = Math.max(0, Math.min(1, fraction))
    return Math.round(clamped * Math.max(0, pages.length - 1))
  }

  const resolvePositionToPage = (position: Book3DTargetPosition): number => {
    let resolvedSectionIndex: number | null =
      position.sectionIndex != null && position.sectionIndex >= 0
        ? position.sectionIndex
        : null
    if (resolvedSectionIndex == null && position.cfi && book.resolveCFI) {
      try {
        const resolved = book.resolveCFI(position.cfi)
        if (resolved && resolved.index >= 0) {
          resolvedSectionIndex = resolved.index
        }
      } catch {
        // Fallback below
      }
    }
    return matchPositionInPages(
      pages,
      sectionStartPages,
      position,
      resolvedSectionIndex,
    )
  }

  const dispose = () => {
    disposed = true
    imageCache.clear()
    for (const url of objectUrls) {
      URL.revokeObjectURL(url)
    }
    objectUrls.length = 0
  }

  return {
    count: pages.length,
    pages,
    sectionStartPages,
    renderPage,
    resolveHrefToPage,
    resolveCfiToPage,
    resolveFractionToPage,
    resolvePositionToPage,
    dispose,
  }
}

export function findBestSnippetOffset(
  haystack: string,
  snippet: string,
  preferredOffset: number | null,
): number {
  const normHaystack = haystack.toLowerCase()
  const normSnippet = normalizeSyncText(snippet).toLowerCase()
  if (normSnippet.length < 6 || !normHaystack) return -1

  const lengths = [48, 32, 20, 12]
  for (const len of lengths) {
    if (normSnippet.length < Math.min(12, len) && len > normSnippet.length) {
      continue
    }
    const needle = normSnippet
      .slice(0, Math.min(len, normSnippet.length))
      .trim()
    if (needle.length < 6) continue
    const matches: number[] = []
    let from = 0
    while (from < normHaystack.length) {
      const idx = normHaystack.indexOf(needle, from)
      if (idx < 0) break
      matches.push(idx)
      from = idx + Math.max(1, needle.length)
    }
    if (matches.length > 0) {
      if (preferredOffset == null || matches.length === 1) {
        return matches[0] ?? -1
      }
      let best = matches[0] ?? 0
      let bestDist = Math.abs(best - preferredOffset)
      for (let i = 1; i < matches.length; i++) {
        const candidate = matches[i]!
        const dist = Math.abs(candidate - preferredOffset)
        if (dist < bestDist) {
          best = candidate
          bestDist = dist
        }
      }
      return best
    }
  }
  return -1
}

export function matchPositionInPages(
  pages: readonly BookPage[],
  sectionStartPages: ReadonlyMap<number, number>,
  position: Book3DTargetPosition,
  resolvedSectionIndex: number | null,
): number {
  if (!pages.length) return 0
  const sectionIdx =
    position.sectionIndex != null && position.sectionIndex >= 0
      ? position.sectionIndex
      : resolvedSectionIndex

  if (sectionIdx != null) {
    const sectionPages = pages.filter((p) => p.sectionIndex === sectionIdx)
    if (sectionPages.length > 0) {
      const snippet = normalizeSyncText(position.snippet ?? '')
      if (snippet.length >= 8) {
        const needleCandidates = [48, 32, 20, 12]
          .map((len) =>
            snippet
              .slice(0, Math.min(len, snippet.length))
              .trim()
              .toLowerCase(),
          )
          .filter((s, idx, arr) => s.length >= 6 && arr.indexOf(s) === idx)

        const preferredIdx =
          position.sectionFraction != null &&
          Number.isFinite(position.sectionFraction)
            ? Math.round(
                Math.max(0, Math.min(1, position.sectionFraction)) *
                  (sectionPages.length - 1),
              )
            : null

        for (const needle of needleCandidates) {
          const matchedOffsets: number[] = []
          for (let i = 0; i < sectionPages.length; i++) {
            const page = sectionPages[i]!
            if (page.pageText.toLowerCase().includes(needle)) {
              matchedOffsets.push(i)
              continue
            }
            if (i > 0) {
              const prev = sectionPages[i - 1]!
              const combined = `${prev.pageText} ${page.pageText}`.toLowerCase()
              const hit = combined.indexOf(needle)
              if (hit >= 0 && hit >= prev.pageText.length) {
                matchedOffsets.push(i)
              }
            }
          }
          if (matchedOffsets.length > 0) {
            if (preferredIdx == null || matchedOffsets.length === 1) {
              return sectionPages[matchedOffsets[0]!]!.index
            }
            let bestOffset = matchedOffsets[0]!
            let bestDist = Math.abs(bestOffset - preferredIdx)
            for (let k = 1; k < matchedOffsets.length; k++) {
              const candidate = matchedOffsets[k]!
              const dist = Math.abs(candidate - preferredIdx)
              if (dist < bestDist) {
                bestOffset = candidate
                bestDist = dist
              }
            }
            return sectionPages[bestOffset]!.index
          }
        }
      }

      if (position.cfi && position.cfi.includes('!')) {
        let bestPage: BookPage | null = null
        for (const page of sectionPages) {
          if (!page.cfi || !page.cfi.includes('!')) continue
          try {
            if (compareCfi(page.cfi, position.cfi) <= 0) {
              bestPage = page
            }
          } catch {
            // Ignore malformed CFI during comparison
          }
        }
        if (bestPage) return bestPage.index
      }

      if (
        position.sectionFraction != null &&
        Number.isFinite(position.sectionFraction)
      ) {
        const clamped = Math.max(0, Math.min(1, position.sectionFraction))
        const offset = Math.round(clamped * (sectionPages.length - 1))
        return sectionPages[offset]?.index ?? sectionPages[0]!.index
      }

      return sectionPages[0]!.index
    }

    const direct = sectionStartPages.get(sectionIdx)
    if (direct !== undefined) return direct
    const nearest = pages.find((p) => p.sectionIndex >= sectionIdx)
    if (nearest) return nearest.index
  }

  if (position.cfi) {
    const exact = pages.find(
      (p) => p.cfi === position.cfi || p.sectionCfi === position.cfi,
    )
    if (exact) return exact.index
  }

  if (position.fraction != null && Number.isFinite(position.fraction)) {
    const clamped = Math.max(0, Math.min(1, position.fraction))
    return Math.round(clamped * Math.max(0, pages.length - 1))
  }

  return 0
}

export function locateAnchorInDocument(
  doc: Document,
  snippet: string,
  charOffsetInSection: number | null,
  sectionFraction: number | null,
): Range | number {
  const fallback = Math.max(0, Math.min(1, sectionFraction ?? 0))
  const root = doc.body ?? doc.documentElement
  if (!root || !snippet) return fallback

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const chars: string[] = []
  const map: { node: Text; offset: number }[] = []
  let prevSpace = true

  let currentNode = walker.nextNode()
  while (currentNode) {
    const parentTag = currentNode.parentElement?.localName.toLowerCase() ?? ''
    if (!SKIP_TAGS.has(parentTag)) {
      const value = currentNode.nodeValue ?? ''
      for (let i = 0; i < value.length; i++) {
        const ch = value[i]!
        if (/\s/.test(ch)) {
          if (!prevSpace) {
            chars.push(' ')
            map.push({ node: currentNode as Text, offset: i })
            prevSpace = true
          }
        } else {
          chars.push(ch)
          map.push({ node: currentNode as Text, offset: i })
          prevSpace = false
        }
      }
    }
    currentNode = walker.nextNode()
  }

  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop()
    map.pop()
  }

  const normDoc = chars.join('')
  if (!normDoc) return fallback

  const preferredOffset =
    charOffsetInSection != null && Number.isFinite(charOffsetInSection)
      ? charOffsetInSection
      : sectionFraction != null && Number.isFinite(sectionFraction)
        ? Math.round(fallback * normDoc.length)
        : null

  const hitIdx = findBestSnippetOffset(normDoc, snippet, preferredOffset)
  if (hitIdx >= 0 && hitIdx < map.length) {
    const pos = map[hitIdx]
    if (pos) {
      try {
        const range = doc.createRange()
        range.setStart(pos.node, pos.offset)
        range.collapse(true)
        return range
      } catch {
        return fallback
      }
    }
  }
  return fallback
}

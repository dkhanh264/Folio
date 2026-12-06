import type { EPUB, TocItem } from './epub.js'

export interface Relocation {
  cfi: string
  fraction: number
  section: { current: number; total: number }
  tocItem?: TocItem
  range?: Range
}

export interface SearchMatch {
  cfi: string
  excerpt: { pre: string; match: string; post: string }
}

export interface SectionLoad {
  doc: Document
  index: number
}

interface Renderer extends HTMLElement {
  setStyles?(styles: string): void
  page?: number
  pages?: number
  atEnd?: boolean
  atStart?: boolean
}

export class View extends HTMLElement {
  book: EPUB
  renderer?: Renderer
  lastLocation?: Relocation
  open(book: EPUB): Promise<void>
  close(): void
  init(options: {
    lastLocation?: string
    showTextStart: boolean
  }): Promise<void>
  goToTextStart(): Promise<unknown>
  goTo(target: string | number): Promise<unknown>
  goToFraction(fraction: number): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  getSectionFractions(): number[]
  search(options: {
    query: string
    matchCase?: boolean
    matchDiacritics?: boolean
    locales?: string
  }): AsyncGenerator<
    { progress: number } | { label: string; subitems: SearchMatch[] } | 'done'
  >
  clearSearch(): void
}

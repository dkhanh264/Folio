import type { EPUB, TocItem } from './epub.js'

export interface Relocation {
  reason: string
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

export interface ViewAnnotation {
  id?: string
  value: string
}

export type DrawOptions = { color: string; writingMode?: string | undefined }
export type DrawAnnotation = (
  rects: DOMRectList,
  options: DrawOptions,
) => SVGElement

export interface DrawAnnotationEvent {
  annotation: ViewAnnotation
  doc: Document
  draw: (draw: DrawAnnotation, options: DrawOptions) => void
}

interface Renderer extends HTMLElement {
  setStyles?(styles: string): void
  getContents(): { doc: Document; index: number }[]
  goTo?(target: {
    index: number
    anchor?: ((doc: Document) => Range | Element | number | null) | number
  }): Promise<void>
  page?: number
  readonly size?: number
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
  getCFI(index: number, range?: Range): string
  resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range }
  getProgressOf(index: number, range: Range): { tocItem?: TocItem }
  addAnnotation(annotation: ViewAnnotation): Promise<unknown>
  deleteAnnotation(annotation: ViewAnnotation): Promise<unknown>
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

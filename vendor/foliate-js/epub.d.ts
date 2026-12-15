export interface TocItem {
  id?: number
  label: string
  href?: string
  subitems?: TocItem[]
}

interface EpubLoader {
  loadText(name: string): Promise<string | null>
  loadBlob(name: string, mime?: string): Promise<Blob | null>
  getSize(name: string): number
}

export class EPUB {
  constructor(loader: EpubLoader)
  init(): Promise<this>
  destroy(): void
  metadata?: { language?: string | string[] }
  toc?: TocItem[]
  sections: {
    id: string
    linear?: string
    size?: number
    cfi?: string
    load: () => Promise<string | null>
    unload: () => void
    createDocument?: () => Promise<Document>
    resolveHref?: (href: string) => string
  }[]
  transformTarget: EventTarget
  loadBlob?: (name: string, mime?: string) => Promise<Blob | null>
  getCover?: () => Promise<Blob | null>
  resolveCFI?: (cfi: string) => {
    index: number
    anchor?: (doc: Document) => Range | Element | null
  } | null
  resolveHref?: (href: string) => {
    index: number
    anchor?: (doc: Document) => Element | number | null
  } | null
  resources?: {
    manifest?: {
      id: string
      href: string
      mediaType?: string
      properties?: string[]
    }[]
  }
}

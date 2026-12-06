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
    load: () => Promise<string | null>
    unload: () => void
  }[]
  transformTarget: EventTarget
}

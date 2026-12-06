import { compare } from '../../vendor/foliate-js/epubcfi.js'
import { Overlayer } from '../../vendor/foliate-js/overlayer.js'
import type {
  DrawAnnotationEvent,
  Relocation,
  View,
} from '../../vendor/foliate-js/view.js'
import type { Annotation, HighlightStyle } from '../ipc.generated'

export const highlightColors = {
  yellow: '#f1bc28',
  green: '#54c889',
  blue: '#59acfc',
  pink: '#f680a7',
  purple: '#aa83ed',
} as const satisfies Partial<Record<HighlightStyle, string>>

export const highlightStyles = [
  'yellow',
  'green',
  'blue',
  'pink',
  'purple',
  'underline',
] as const satisfies readonly HighlightStyle[]

export interface AnnotationAnchor {
  cfi: string
  text: string
}

export interface BookmarkPage extends AnnotationAnchor {
  end: string
}

export function bookmarkPage(view: View, location: Relocation): BookmarkPage {
  const { range, section, cfi } = location
  if (!range) return { cfi, end: cfi, text: location.tocItem?.label ?? '' }
  const start = range.cloneRange()
  start.collapse(true)
  const end = range.cloneRange()
  end.collapse(false)
  return {
    cfi: view.getCFI(section.current, start),
    end: view.getCFI(section.current, end),
    text: Array.from(range.toString().trim().replace(/\s+/g, ' '))
      .slice(0, 160)
      .join(''),
  }
}

export function bookmarkOnPage(items: Annotation[], page: BookmarkPage | null) {
  return (
    page &&
    items.find(
      (item) =>
        item.kind === 'bookmark' &&
        compare(item.cfi, page.cfi) >= 0 &&
        (compare(item.cfi, page.end) < 0 || item.cfi === page.cfi),
    )
  )
}

export function connectAnnotations(
  view: View,
  signal: AbortSignal,
  reportError: () => void,
) {
  let items = new Map<string, Annotation>()

  function paint(item: Annotation, remove = false) {
    const mark = { id: item.id, value: item.cfi }
    const operation = remove
      ? view.deleteAnnotation(mark)
      : view.addAnnotation(mark)
    void operation.catch(() => {
      if (!signal.aborted) reportError()
    })
  }

  view.addEventListener(
    'draw-annotation',
    (event) => {
      const { annotation, doc, draw } = (
        event as CustomEvent<DrawAnnotationEvent>
      ).detail
      const item = items.get(annotation.id ?? '')
      if (!item) return
      const writingMode = doc.defaultView?.getComputedStyle(
        doc.body ?? doc.documentElement,
      ).writingMode
      if (item.kind === 'note')
        draw(Overlayer.squiggly, { color: '#b479ed', writingMode })
      else if (item.color === 'underline')
        draw(Overlayer.underline, { color: '#d08742', writingMode })
      else if (item.color)
        draw(Overlayer.highlight, { color: highlightColors[item.color] })
    },
    { signal },
  )
  view.addEventListener(
    'create-overlay',
    (event) => {
      const { index } = (event as CustomEvent<{ index: number }>).detail
      // The renderer attaches the overlay after dispatching this event.
      queueMicrotask(() => {
        if (signal.aborted) return
        for (const item of items.values()) {
          try {
            if (view.resolveCFI(item.cfi).index === index) paint(item)
          } catch {
            reportError()
          }
        }
      })
    },
    { signal },
  )

  return (annotations: Annotation[]) => {
    const previous = items
    items = new Map(
      annotations
        .filter((item) => item.kind !== 'bookmark')
        .map((item) => [item.id, item]),
    )
    for (const item of previous.values()) {
      if (!items.has(item.id)) paint(item, true)
    }
    for (const item of items.values()) {
      const old = previous.get(item.id)
      if (!old || old.color !== item.color) paint(item)
    }
  }
}

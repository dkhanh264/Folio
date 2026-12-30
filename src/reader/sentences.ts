import { collapse, compare } from '../../vendor/foliate-js/epubcfi.js'
import { loadSectionFrame } from '../../vendor/foliate-js/section-frame.js'
import {
  speechNodeText,
  textWalker,
} from '../../vendor/foliate-js/text-walker.js'
import type { sentenceRanges } from '../../vendor/foliate-js/tts.js'
import type { View } from '../../vendor/foliate-js/view.js'
import type { SpokenSentence } from '../ipc.generated'

export interface ReaderSentence extends SpokenSentence {
  index: number
  paragraph: number
  chapter: string
}

const silentCharacter = /[\u00ad\u200b-\u200d\u2060\ufeff]/u
const silentCharacters = new RegExp(silentCharacter, 'gu')

export function cleanSpeechText(text: string) {
  return text.replace(silentCharacters, '').replace(/\s+/g, ' ').trim()
}

export function firstSentenceAt(sentences: ReaderSentence[], cfi: string) {
  const point = collapse(cfi)
  return sentences.findIndex(
    (sentence) => compare(collapse(sentence.id, true), point) > 0,
  )
}

export function sentenceVisible(sentence: string, page: string) {
  return (
    compare(collapse(sentence, true), collapse(page)) > 0 &&
    compare(collapse(sentence), collapse(page, true)) < 0
  )
}

function filterFor(doc: Document) {
  const ignored = new WeakMap<Element, boolean>()
  const hidden = (element: Element): boolean => {
    const cached = ignored.get(element)
    if (cached !== undefined) return cached
    const type =
      element.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ??
      element.getAttribute('epub:type') ??
      ''
    const style = doc.defaultView?.getComputedStyle(element)
    const excluded =
      element.matches(
        'script, style, noscript, rt, rp, svg, [hidden], [aria-hidden="true"], [role~="doc-noteref"], [role~="doc-pagebreak"]',
      ) ||
      /(?:^|\s)(?:noteref|pagebreak)(?:\s|$)/.test(type) ||
      style?.display === 'none' ||
      style?.visibility === 'hidden' ||
      style?.visibility === 'collapse' ||
      Boolean(element.parentElement && hidden(element.parentElement))
    ignored.set(element, excluded)
    return excluded
  }
  return (node: Node) => {
    const element =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as Element)
        : node.parentElement
    if (element && hidden(element)) return NodeFilter.FILTER_REJECT
    return node.nodeType === Node.ELEMENT_NODE && element?.localName !== 'br'
      ? NodeFilter.FILTER_SKIP
      : NodeFilter.FILTER_ACCEPT
  }
}

function collect(
  view: View,
  doc: Document,
  index: number,
  language: string,
  ranges: typeof sentenceRanges,
) {
  const sentences: ReaderSentence[] = []
  for (const entry of ranges(doc, textWalker, language, filterFor(doc))) {
    const text = cleanSpeechText(entry.text)
    if (!/[\p{L}\p{N}]/u.test(text)) continue
    sentences.push({
      id: view.getCFI(index, entry.range),
      text,
      paragraph: entry.paragraph,
      chapter: view.getProgressOf(index, entry.range).tocItem?.label ?? '',
      index,
    })
  }
  return sentences
}

export function spokenWord(
  view: View,
  sentence: ReaderSentence,
  start: number,
  end: number,
) {
  const content = view.renderer
    ?.getContents()
    .find(({ index }) => index === sentence.index)
  if (!content || start < 0 || end <= start || end > sentence.text.length)
    return
  const { doc } = content
  const range = view.resolveCFI(sentence.id).anchor(doc)
  const root = range.commonAncestorContainer
  const filter = filterFor(doc)
  const walker = doc.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT |
      NodeFilter.SHOW_TEXT |
      NodeFilter.SHOW_CDATA_SECTION,
    { acceptNode: filter },
  )
  const word = doc.createRange()
  let offset = 0
  let space = false
  let started = false
  let node =
    root.nodeType === Node.TEXT_NODE ||
    root.nodeType === Node.CDATA_SECTION_NODE
      ? root
      : walker.nextNode()
  while (node) {
    if (
      range.intersectsNode(node) &&
      filter(node) === NodeFilter.FILTER_ACCEPT
    ) {
      const text = speechNodeText(node)
      const from = node === range.startContainer ? range.startOffset : 0
      const to = node === range.endContainer ? range.endOffset : text.length
      for (let index = from; index < to; index++) {
        const character = text.charAt(index)
        if (silentCharacter.test(character)) continue
        if (/\s/u.test(character)) {
          space = offset > 0
          continue
        }
        if (space) {
          offset++
          space = false
        }
        if (offset === start) {
          word.setStart(node, index)
          started = true
        }
        offset++
        if (offset === end && started) {
          word.setEnd(node, index + 1)
          return view.getCFI(sentence.index, word)
        }
      }
    }
    node = walker.nextNode()
  }
}

export async function readSectionSentences(
  view: View,
  index: number,
  language: string,
  signal: AbortSignal,
) {
  const { sentenceRanges } = await import('../../vendor/foliate-js/tts.js')
  signal.throwIfAborted()
  const loaded = view.renderer
    ?.getContents()
    .find((entry) => entry.index === index)
  if (loaded) return collect(view, loaded.doc, index, language, sentenceRanges)

  const section = view.book.sections[index]
  if (!section) return []
  const source = await section.load()
  if (!source) return []
  const frame = document.createElement('iframe')
  frame.sandbox.add('allow-same-origin')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  Object.assign(frame.style, {
    position: 'fixed',
    left: '-110vw',
    visibility: 'hidden',
    width: `${view.clientWidth}px`,
    height: `${view.clientHeight}px`,
  })
  // Android WebView and older WebKit lack AbortSignal.any.
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(
    () =>
      controller.abort(
        new DOMException('EPUB section timed out', 'TimeoutError'),
      ),
    15000,
  )
  try {
    const doc = await loadSectionFrame(frame, source, {
      parent: document.body,
      signal: controller.signal,
    })
    controller.signal.throwIfAborted()
    if (!doc.body) throw new Error('Unable to read EPUB section for speech')
    return collect(view, doc, index, language, sentenceRanges)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
    frame.remove()
    section.unload()
  }
}

import { Overlayer } from '../../vendor/foliate-js/overlayer.js'
import type {
  DrawAnnotationEvent,
  Relocation,
  View,
} from '../../vendor/foliate-js/view.js'
import { errorKey, speechApi } from '../ipc'
import { isAndroid } from '../useAndroidBack'
import type {
  SpeechBatch,
  SpeechEvent,
  SpeechOptions,
  SpeechVoice,
} from '../ipc.generated'
import {
  firstSentenceAt,
  readSectionSentences,
  sentenceVisible,
  spokenWord,
  type ReaderSentence,
} from './sentences'

const batchSize = 64
const openingSentenceCount = 2
const markId = 'folio-narration'
const wordId = 'folio-narration-word'

const voicePreference = 'folio.readingVoice'
const defaultVoice = 'zerotts:int8:maichi'

export function defaultNarrationOptions(): NarrationOptions {
  let voiceId = defaultVoice
  try {
    const storedVoice = localStorage.getItem(voicePreference)
    if (
      storedVoice &&
      /^(android:|zerotts:int8:|vieneu:v3(turbo|nano):)/.test(storedVoice)
    )
      voiceId = storedVoice
  } catch {
    // The selection still works for this reader if storage is unavailable.
  }
  return {
    rate: 1,
    voiceId,
    stopAfterMinutes: null,
    follow: true,
    stopAtChapter: false,
  }
}

export interface NarrationOptions extends SpeechOptions {
  follow: boolean
  stopAtChapter: boolean
}

export interface NarrationState {
  status: 'idle' | 'loading' | 'playing' | 'paused'
  sentence: ReaderSentence | null
  voice: SpeechVoice | null
  error: string | null
}

export const idleNarration: NarrationState = {
  status: 'idle',
  sentence: null,
  voice: null,
  error: null,
}

function playbackChanged(previous: NarrationOptions, next: NarrationOptions) {
  return (
    previous.rate !== next.rate ||
    previous.voiceId !== next.voiceId ||
    previous.stopAfterMinutes !== next.stopAfterMinutes ||
    previous.stopAtChapter !== next.stopAtChapter
  )
}

type NarrationSource =
  | { type: 'book'; cfi: string | undefined; section: number }
  | { type: 'preview' }

interface Run {
  id: string
  lifetime: AbortController
  options: NarrationOptions
  chapters: Map<number, Promise<ReaderSentence[]>>
  sentences: Map<string, { sentence: ReaderSentence; offset: number }>
  iterator: AsyncGenerator<SpeechBatch> | null
  source: NarrationSource
  ready: boolean
  feeding: boolean
  pendingFeed: boolean
  stopControl: 'cancel' | 'stop'
}

function newRun(options: NarrationOptions, source: NarrationSource): Run {
  return {
    id: crypto.randomUUID(),
    lifetime: new AbortController(),
    options,
    chapters: new Map(),
    sentences: new Map(),
    iterator: null,
    source,
    ready: false,
    feeding: false,
    pendingFeed: false,
    stopControl: 'cancel',
  }
}

function openingEnd(source: string, offset: number, limit: number) {
  let end = source.length
  if (end - offset > limit + 12) {
    const head = source.slice(offset, offset + limit + 1)
    const clause = Math.max(
      ...Array.from(head.matchAll(/[,;:!?—] /g), (m) => m.index + 1),
    )
    const split = clause >= 28 ? clause : head.lastIndexOf(' ')
    if (
      split >= 28 &&
      /[\p{L}\p{N}]/u.test(head.slice(0, split)) &&
      /[\p{L}\p{N}]/u.test(source.slice(offset + split))
    )
      end = offset + split
  }
  return end
}

// The 3D view has no foliate text ranges. It can prime the worker using
// the visible text, but only an exact voice/text cache hit can be replayed.
export function prepare3DPage(page: string, options: NarrationOptions) {
  if (isAndroid || !page || !/^(zerotts:|vieneu:)/.test(options.voiceId ?? ''))
    return
  let timer: ReturnType<typeof setTimeout> | undefined
  let session: string | undefined
  function cancel(control: 'cancel' | 'stop') {
    clearTimeout(timer)
    if (!session) return
    void speechApi.control(session, control).catch(() => undefined)
    session = undefined
  }
  function schedule() {
    if (document.hidden) return cancel('stop')
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (document.hidden || session) return
      const head = page.slice(0, 480)
      const first = head.match(/^[^.!?。！？]*[.!?。！？]*/u)?.[0]?.trim() ?? ''
      const text = first.slice(0, openingEnd(first, 0, 64))
      if (!/[\p{L}\p{N}]/u.test(text) || text.length > 112) return
      const id = crypto.randomUUID()
      session = id
      void speechApi
        .prepare(
          id,
          { sentences: [{ id: 'page', text }], complete: false },
          options,
        )
        .then(() => {
          if (session !== id) return speechApi.control(id, 'cancel')
        })
        .catch(() => undefined)
    }, 280)
  }
  schedule()
  document.addEventListener('visibilitychange', schedule)
  return () => {
    document.removeEventListener('visibilitychange', schedule)
    cancel('cancel')
  }
}

// Android splits audio inside its player. The other players consume a full
// waveform per request, so split just the opening at a clause or word boundary.
// Keep offsets in UTF-16 for word highlights in the original EPUB sentence.
function* speechParts(
  run: Run,
  chapter: ReaderSentence[],
  start: number,
  opening: boolean,
) {
  let remaining = opening && !isAndroid ? openingSentenceCount : 0
  for (let i = start; i < chapter.length; i++) {
    const sentence = chapter[i]!
    let offset = 0
    const source = sentence.text
    do {
      let end = source.length
      if (remaining > 0) {
        const limit = remaining === openingSentenceCount ? 64 : 112
        remaining--
        end = openingEnd(source, offset, limit)
      }
      const id = offset ? sentence.id + '#' + offset : sentence.id
      run.sentences.set(id, { sentence, offset })
      yield { id, text: source.slice(offset, end) }
      offset = end + 1
    } while (offset < source.length)
  }
}

export class Narrator {
  #state = idleNarration
  #run: Run | null = null
  #lifetime = new AbortController()
  #options = defaultNarrationOptions()
  #mark: string | null = null
  #word: string | null = null
  #following = 0
  #navigationTimer: ReturnType<typeof setTimeout> | undefined
  #preparationTimer: ReturnType<typeof setTimeout> | undefined
  #prepared: Run | null = null
  #prepareEnabled = false
  #speechPosition: Promise<void> = Promise.resolve()
  #starting: Promise<void> = Promise.resolve()
  #language: string

  constructor(
    private view: View,
    private changed: (state: NarrationState) => void,
    private savePosition: (cfi: string, location: Relocation) => void,
  ) {
    const lang = view.book.metadata?.language
    this.#language = (Array.isArray(lang) ? lang[0] : lang) || 'und'
    const { signal } = this.#lifetime
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.#cancelPreparation('stop')
        else this.#schedulePreparation(0)
      },
      { signal },
    )
    view.addEventListener(
      'draw-annotation',
      (event) => {
        const { annotation, draw } = (event as CustomEvent<DrawAnnotationEvent>)
          .detail
        if (annotation.id === markId)
          draw(Overlayer.sentenceOutline, { color: '#168f92' })
        if (annotation.id === wordId)
          draw(Overlayer.highlight, { color: '#2fc8b7' })
      },
      { signal },
    )
    view.addEventListener(
      'create-overlay',
      () => {
        queueMicrotask(() => {
          if (signal.aborted) return
          if (this.#mark) void this.#paint(this.#mark)
          if (this.#word) void this.#paint(this.#word, false, wordId)
        })
      },
      { signal },
    )
    view.addEventListener(
      'relocate',
      (event) => {
        this.#relocate((event as CustomEvent<Relocation>).detail)
      },
      { signal },
    )
  }

  #publish(state: NarrationState) {
    this.#state = state
    if (!this.#lifetime.signal.aborted) this.changed(state)
  }

  #nextSection(index: number, direction = 1): number | null {
    const { sections } = this.view.book
    for (
      let candidate = index + direction;
      candidate >= 0 && candidate < sections.length;
      candidate += direction
    ) {
      if (sections[candidate]?.linear !== 'no') return candidate
    }
    return null
  }

  #chapter(run: Run, index: number) {
    const cached = run.chapters.get(index)
    if (cached) return cached
    const loaded = readSectionSentences(
      this.view,
      index,
      this.#language,
      run.lifetime.signal,
    )
    run.chapters.set(index, loaded)
    return loaded
  }

  enablePreparation() {
    this.#prepareEnabled = true
    this.#schedulePreparation(0)
  }

  #schedulePreparation(delay: number) {
    if (!this.#prepareEnabled || this.#run || this.#lifetime.signal.aborted)
      return
    clearTimeout(this.#preparationTimer)
    this.#preparationTimer = setTimeout(
      () => void this.#prepareOpening(),
      Math.max(150, delay),
    )
  }

  #cancelPreparation(control: 'cancel' | 'stop') {
    clearTimeout(this.#preparationTimer)
    const run = this.#prepared
    this.#prepared = null
    if (!run) return
    run.lifetime.abort()
    this.#starting = this.#starting
      .then(() => speechApi.control(run.id, control))
      .catch(() => undefined)
  }

  async #prepareOpening() {
    const location = this.view.lastLocation
    if (!location?.cfi || this.#run || this.#lifetime.signal.aborted) return
    if (
      document.hidden ||
      !/^(zerotts:|vieneu:)/.test(this.#options.voiceId ?? '')
    )
      return
    const cfi = location.cfi
    const index = location.section.current
    if (
      this.#prepared?.source.type === 'book' &&
      this.#prepared.source.cfi === cfi &&
      this.#prepared.options.voiceId === this.#options.voiceId
    )
      return
    this.#cancelPreparation('cancel')
    const run = newRun(this.#options, { type: 'book', cfi, section: index })
    this.#prepared = run
    try {
      let chapter = await this.#chapter(run, index)
      if (this.#prepared !== run) return
      let first = firstSentenceAt(chapter, cfi)
      // Covers and chapter ends can have no remaining speech. Follow the
      // foreground iterator into the next section without scanning the book.
      if (first < 0 && !run.options.stopAtChapter) {
        const next = this.#nextSection(index)
        if (next !== null) {
          chapter = await this.#chapter(run, next)
          if (this.#prepared !== run) return
          first = chapter.length ? 0 : -1
        }
      }
      if (first < 0) return
      const sentences: SpeechBatch['sentences'] = []
      for (const part of speechParts(run, chapter, first, true)) {
        sentences.push(part)
        if (sentences.length === openingSentenceCount) break
      }
      if (!isAndroid && sentences.some(({ text }) => text.length > 480)) return
      const request = this.#starting.then(() => {
        if (this.#prepared !== run) return
        return speechApi.prepare(
          run.id,
          {
            sentences: isAndroid
              ? sentences.map(({ id, text }) => ({
                  id,
                  text: text.slice(0, 384).replace(/[\uD800-\uDBFF]$/, ''),
                }))
              : sentences,
            complete: false,
          },
          run.options,
        )
      })
      this.#starting = request.catch(() => undefined)
      await request
    } catch {
      // An unavailable preparation still permits a normal foreground start.
      if (this.#prepared === run) this.#prepared = null
    }
  }

  async *#batches(
    run: Run,
    firstIndex: number,
    firstOffset: number,
  ): AsyncGenerator<SpeechBatch> {
    let offset = firstOffset
    let opening = true
    for (
      let index: number | null = firstIndex;
      index !== null;
      index = this.#nextSection(index)
    ) {
      run.lifetime.signal.throwIfAborted()
      const chapter = await this.#chapter(run, index)
      const lastChapter =
        run.options.stopAtChapter || this.#nextSection(index) === null
      const parts = speechParts(run, chapter, offset, opening)
      let next = parts.next()
      while (!next.done) {
        const size = opening ? openingSentenceCount : batchSize
        const sentences: SpeechBatch['sentences'] = []
        while (!next.done && sentences.length < size) {
          sentences.push(next.value)
          next = parts.next()
        }
        opening = false
        const complete = lastChapter && !!next.done
        yield { sentences, complete }
        if (complete) return
      }
      if (lastChapter) break
      offset = 0
    }
    yield { sentences: [], complete: true }
  }

  async start(cfi?: string, section?: number) {
    const location = this.view.lastLocation
    if (!location) return
    const target = cfi ?? (section === undefined ? location.cfi : undefined)
    const index =
      section ??
      (target ? this.view.resolveCFI(target).index : location.section.current)
    this.#cancel()
    clearTimeout(this.#preparationTimer)
    const prepared = this.#prepared
    let run: Run
    if (
      prepared?.source.type === 'book' &&
      prepared.source.cfi === target &&
      prepared.source.section === index &&
      prepared.options.voiceId === this.#options.voiceId
    ) {
      this.#prepared = null
      prepared.options = this.#options
      run = prepared
    } else {
      this.#cancelPreparation('cancel')
      run = newRun(this.#options, { type: 'book', cfi: target, section: index })
    }
    this.#run = run
    this.#publish({ ...idleNarration, status: 'loading' })
    try {
      const sentences = await this.#chapter(run, index)
      const found = target ? firstSentenceAt(sentences, target) : 0
      const start = found < 0 ? sentences.length : found
      run.iterator = this.#batches(run, index, start)
      const first = await run.iterator.next()
      if (this.#run !== run || first.done) return
      if (!first.value.sentences.length) {
        this.#run = null
        this.#publish({ ...idleNarration, error: 'speech.noText' })
        return
      }
      await this.#begin(run, first.value)
      if (!first.value.complete) this.#requestFeed(run)
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  async preview(text: string) {
    this.#cancel()
    this.#cancelPreparation('cancel')
    const run = newRun(this.#options, { type: 'preview' })
    this.#run = run
    this.#publish({ ...idleNarration, status: 'loading' })
    try {
      await this.#begin(run, {
        sentences: [{ id: 'preview', text }],
        complete: true,
      })
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  #begin(run: Run, batch: SpeechBatch) {
    const { rate, voiceId, stopAfterMinutes } = run.options
    const start = this.#starting.then(async () => {
      if (this.#run !== run) return
      await speechApi.start(
        run.id,
        batch,
        { rate, voiceId, stopAfterMinutes },
        (event) => this.#event(run, event),
      )
      if (this.#run !== run) {
        await speechApi.control(run.id, run.stopControl).catch(() => undefined)
        return
      }
      run.ready = true
      if (run.pendingFeed) this.#requestFeed(run)
    })
    this.#starting = start.catch(() => undefined)
    return start
  }

  #requestFeed(run: Run) {
    run.pendingFeed = true
    if (run.ready && !run.feeding && run.iterator)
      void this.#feed(run, run.iterator)
  }

  async #feed(run: Run, iterator: AsyncGenerator<SpeechBatch>) {
    run.feeding = true
    try {
      while (this.#run === run && run.pendingFeed) {
        run.pendingFeed = false
        const next = await iterator.next()
        if (this.#run !== run || next.done) return
        await speechApi.enqueue(run.id, next.value)
      }
    } catch (error) {
      this.#fail(run, errorKey(error))
    } finally {
      run.feeding = false
    }
  }

  #event(run: Run, event: SpeechEvent) {
    if (this.#run !== run) return
    switch (event.type) {
      case 'queueLow':
        this.#requestFeed(run)
        return
      case 'sentenceStarted': {
        const sentence = run.sentences.get(event.id)?.sentence ?? null
        this.#publish({
          status: 'playing',
          sentence,
          voice: event.voice,
          error: null,
        })
        if (sentence) {
          const location = this.view.lastLocation
          if (location) this.savePosition(sentence.id, location)
          this.#schedule(run, () => this.#show(run, sentence))
        }
        return
      }
      case 'wordBoundary': {
        const part = run.sentences.get(event.id)
        if (part)
          this.#schedule(run, () =>
            this.#showWord(
              run,
              part.sentence,
              part.offset + event.start,
              part.offset + event.end,
            ),
          )
        return
      }
      case 'paused':
        this.#publish({ ...this.#state, status: 'paused' })
        return
      case 'resumed':
        this.#publish({ ...this.#state, status: 'playing' })
        return
      case 'ended':
        this.#cancel(null)
        this.#publish(idleNarration)
        if (run.source.type === 'preview') this.#schedulePreparation(0)
        return
      case 'error':
        this.#fail(run, `errors.${event.code}`)
    }
  }

  #schedule(run: Run, display: () => Promise<void>) {
    this.#speechPosition = this.#speechPosition.then(display).catch(() => {
      this.#fail(run, 'errors.speechFailed')
    })
  }

  async #paint(cfi: string, remove = false, id = markId) {
    try {
      const mark = { id, value: cfi }
      await (remove
        ? this.view.deleteAnnotation(mark)
        : this.view.addAnnotation(mark))
    } catch (error) {
      if (!this.#lifetime.signal.aborted) console.error(error)
    }
  }

  async #show(run: Run, sentence: ReaderSentence) {
    if (this.#run !== run) return
    this.#clearWord()
    if (this.#mark) await this.#paint(this.#mark, true)
    if (this.#run !== run) return
    const location = this.view.lastLocation
    if (!location) return
    if (this.#options.follow && !sentenceVisible(sentence.id, location.cfi)) {
      await this.#follow(sentence.id)
    }
    if (this.#run !== run) return
    this.#mark = sentence.id
    await this.#paint(sentence.id)
    const current = this.view.lastLocation
    if (current && this.#run === run) this.savePosition(sentence.id, current)
  }

  async #follow(cfi: string) {
    clearTimeout(this.#navigationTimer)
    this.#following++
    try {
      await this.view.goTo(cfi)
    } finally {
      this.#following--
    }
  }

  async #showWord(
    run: Run,
    sentence: ReaderSentence,
    start: number,
    end: number,
  ) {
    if (this.#run !== run || this.#mark !== sentence.id) return
    const word = spokenWord(this.view, sentence, start, end)
    const location = this.view.lastLocation
    if (!word || !location) return
    this.#clearWord()
    const moved = this.#options.follow && !sentenceVisible(word, location.cfi)
    if (moved) await this.#follow(word)
    if (this.#run !== run) return
    this.#word = word
    await this.#paint(word, false, wordId)
    const current = this.view.lastLocation
    if (moved && current && this.#run === run) this.savePosition(word, current)
  }

  #clearWord() {
    if (this.#word) {
      void this.#paint(this.#word, true, wordId)
      this.#word = null
    }
  }

  #relocate(location: Relocation) {
    const run = this.#run
    if (!run) {
      if (location.reason !== 'anchor' && location.reason !== 'selection')
        this.#schedulePreparation(location.reason === 'scroll' ? 280 : 0)
      return
    }
    if (
      run.source.type === 'preview' ||
      this.#following ||
      !this.#options.follow ||
      this.#state.status === 'paused'
    )
      return
    clearTimeout(this.#navigationTimer)
    if (location.reason === 'anchor' || location.reason === 'selection') return
    if (location.reason === 'scroll' || location.reason === 'snap') {
      const sentence = this.#state.sentence
      if (sentence && sentenceVisible(sentence.id, location.cfi)) return
      this.#navigationTimer = setTimeout(() => {
        const latest = this.view.lastLocation
        const current = this.#state.sentence
        if (
          this.#run !== run ||
          this.#following ||
          !this.#options.follow ||
          this.#state.status === 'paused' ||
          !latest ||
          (current && sentenceVisible(current.id, latest.cfi))
        )
          return
        void this.start(latest.cfi)
      }, 150)
    } else {
      void this.start(location.cfi)
    }
  }

  async playPause() {
    const run = this.#run
    if (!run) return this.start()
    if (!run.ready) return
    if (
      this.#state.status === 'paused' &&
      playbackChanged(run.options, this.#options)
    )
      return this.#restart(run)
    const action = this.#state.status === 'paused' ? 'resume' : 'pause'
    try {
      await speechApi.control(run.id, action)
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  async step(unit: 'sentence' | 'paragraph' | 'chapter', direction: -1 | 1) {
    const run = this.#run
    const current = this.#state.sentence
    if (!run || !current) return
    try {
      if (unit !== 'chapter') {
        const sentences = await this.#chapter(run, current.index)
        if (this.#run !== run) return
        const index = sentences.findIndex(({ id }) => id === current.id)
        const next =
          unit === 'sentence'
            ? sentences[index + direction]
            : direction === 1
              ? sentences.find(
                  (sentence) => sentence.paragraph > current.paragraph,
                )
              : sentences.find(
                  (sentence) =>
                    sentence.paragraph ===
                    sentences
                      .slice(0, index)
                      .reverse()
                      .find(
                        (sentence) => sentence.paragraph < current.paragraph,
                      )?.paragraph,
                )
        if (next) {
          await this.start(next.id)
          return
        }
      }
      const section = this.#nextSection(current.index, direction)
      if (section !== null) await this.start(undefined, section)
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  setOptions(options: NarrationOptions) {
    const previous = this.#options
    this.#options = options
    const voiceChanged = previous.voiceId !== options.voiceId
    if (voiceChanged) {
      try {
        if (options.voiceId)
          localStorage.setItem(voicePreference, options.voiceId)
        else localStorage.removeItem(voicePreference)
      } catch {
        // Keep the selection in memory for the current reader.
      }
    }
    const run = this.#run
    if (
      !run &&
      (voiceChanged || previous.stopAtChapter !== options.stopAtChapter)
    ) {
      this.#cancelPreparation('cancel')
      this.#schedulePreparation(0)
      return
    }
    if (!run || !playbackChanged(previous, options)) return
    if (run.source.type === 'preview') {
      if (voiceChanged) this.stop()
    } else if (
      this.#state.status === 'playing' ||
      this.#state.status === 'loading'
    )
      void this.#restart(run)
  }

  async #restart(run: Run) {
    if (run.source.type === 'preview') return this.stop()
    const sentence = this.#state.sentence
    if (sentence) return this.start(sentence.id)
    return this.start(run.source.cfi, run.source.section)
  }

  #fail(run: Run, error: string) {
    if (this.#run !== run) return
    this.#cancel('stop')
    this.#publish({
      ...idleNarration,
      error: error === 'errors.unexpected' ? 'errors.speechFailed' : error,
    })
  }

  #cancel(control: Run['stopControl'] | null = 'cancel') {
    clearTimeout(this.#navigationTimer)
    const run = this.#run
    this.#run = null
    if (run) {
      run.lifetime.abort()
      if (control) {
        run.stopControl = control
        void speechApi.control(run.id, control).catch(() => undefined)
      }
    }
    if (this.#mark) {
      void this.#paint(this.#mark, true)
      this.#mark = null
    }
    this.#clearWord()
  }

  stop() {
    this.#cancelPreparation('stop')
    this.#cancel('stop')
    this.#publish(idleNarration)
  }

  dispose() {
    this.#lifetime.abort()
    this.#cancelPreparation('stop')
    this.#cancel('stop')
  }
}

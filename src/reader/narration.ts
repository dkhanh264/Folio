import { Overlayer } from '../../vendor/foliate-js/overlayer.js'
import type {
  DrawAnnotationEvent,
  Relocation,
  View,
} from '../../vendor/foliate-js/view.js'
import { errorKey, speechApi } from '../ipc'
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
const markId = 'folio-narration'
const wordId = 'folio-narration-word'

export const defaultNarrationOptions: NarrationOptions = {
  rate: 1,
  voiceId: null,
  stopAfterMinutes: null,
  follow: true,
  stopAtChapter: false,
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

interface Run {
  id: string
  lifetime: AbortController
  options: NarrationOptions
  chapters: Map<number, Promise<ReaderSentence[]>>
  sentences: Map<string, ReaderSentence>
  iterator: AsyncGenerator<SpeechBatch> | null
  preview: boolean
  ready: boolean
  feeding: boolean
  pendingFeed: boolean
}

function newRun(options: NarrationOptions, preview = false): Run {
  return {
    id: crypto.randomUUID(),
    lifetime: new AbortController(),
    options,
    chapters: new Map(),
    sentences: new Map(),
    iterator: null,
    preview,
    ready: false,
    feeding: false,
    pendingFeed: false,
  }
}

export class Narrator {
  #state = idleNarration
  #run: Run | null = null
  #lifetime = new AbortController()
  #options = defaultNarrationOptions
  #mark: string | null = null
  #word: string | null = null
  #following = 0
  #navigationTimer: ReturnType<typeof setTimeout> | undefined
  #speechPosition: Promise<void> = Promise.resolve()
  #language: string

  constructor(
    private view: View,
    private changed: (state: NarrationState) => void,
    private savePosition: (cfi: string, location: Relocation) => void,
  ) {
    const lang = view.book.metadata?.language
    this.#language = (Array.isArray(lang) ? lang[0] : lang) || 'und'
    const { signal } = this.#lifetime
    view.addEventListener(
      'draw-annotation',
      (event) => {
        const { annotation, draw } = (event as CustomEvent<DrawAnnotationEvent>)
          .detail
        if (annotation.id === markId)
          draw(Overlayer.outline, { color: '#168f92' })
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

  async *#batches(
    run: Run,
    firstIndex: number,
    firstOffset: number,
  ): AsyncGenerator<SpeechBatch> {
    let offset = firstOffset
    for (
      let index: number | null = firstIndex;
      index !== null;
      index = this.#nextSection(index)
    ) {
      run.lifetime.signal.throwIfAborted()
      const chapter = await this.#chapter(run, index)
      const lastChapter =
        run.options.stopAtChapter || this.#nextSection(index) === null
      for (let start = offset; start < chapter.length; start += batchSize) {
        const slice = chapter.slice(start, start + batchSize)
        for (const sentence of slice) run.sentences.set(sentence.id, sentence)
        const complete = lastChapter && start + slice.length === chapter.length
        yield {
          sentences: slice.map(({ id, text, language }) => ({
            id,
            text,
            language,
          })),
          complete,
        }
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
    const run = newRun(this.#options)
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

  async preview(text: string, language: string) {
    this.#cancel()
    const run = newRun(this.#options, true)
    this.#run = run
    this.#publish({ ...idleNarration, status: 'loading' })
    try {
      await this.#begin(run, {
        sentences: [{ id: 'preview', text, language }],
        complete: true,
      })
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  async #begin(run: Run, batch: SpeechBatch) {
    const { rate, voiceId, stopAfterMinutes } = run.options
    await speechApi.start(
      run.id,
      batch,
      { rate, voiceId, stopAfterMinutes },
      (event) => this.#event(run, event),
    )
    run.ready = true
    if (this.#run === run && run.pendingFeed) this.#requestFeed(run)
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
        const sentence = run.sentences.get(event.id) ?? null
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
        const sentence = run.sentences.get(event.id)
        if (sentence)
          this.#schedule(run, () =>
            this.#showWord(run, sentence, event.start, event.end),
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
        this.#cancel(false)
        this.#publish(idleNarration)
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
    if (
      !this.#run ||
      this.#run.preview ||
      this.#following ||
      !this.#options.follow ||
      this.#state.status === 'paused' ||
      location.reason === 'anchor' ||
      location.reason === 'selection'
    )
      return
    clearTimeout(this.#navigationTimer)
    if (location.reason === 'scroll' || location.reason === 'snap') {
      this.#navigationTimer = setTimeout(
        () => void this.start(location.cfi),
        150,
      )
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
      this.#state.sentence &&
      playbackChanged(run.options, this.#options)
    )
      return this.start(this.#state.sentence.id)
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
    if (this.#state.status !== 'playing' || !this.#state.sentence) return
    if (playbackChanged(previous, options))
      void this.start(this.#state.sentence.id)
  }

  #fail(run: Run, error: string) {
    if (this.#run !== run) return
    this.#cancel()
    this.#publish({
      ...idleNarration,
      error: error === 'errors.unexpected' ? 'errors.speechFailed' : error,
    })
  }

  #cancel(sendStop = true) {
    clearTimeout(this.#navigationTimer)
    const run = this.#run
    this.#run = null
    if (run) {
      run.lifetime.abort()
      if (sendStop)
        void speechApi.control(run.id, 'stop').catch(() => undefined)
    }
    if (this.#mark) {
      void this.#paint(this.#mark, true)
      this.#mark = null
    }
    this.#clearWord()
  }

  stop() {
    this.#cancel()
    this.#publish(idleNarration)
  }

  dispose() {
    this.#lifetime.abort()
    this.#cancel()
  }
}

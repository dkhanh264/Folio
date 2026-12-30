import { Overlayer } from '../../vendor/foliate-js/overlayer.js'
import { prepareSentenceBoundaries } from '../../vendor/foliate-js/tts.js'
import type {
  DrawAnnotationEvent,
  Relocation,
  View,
} from '../../vendor/foliate-js/view.js'
import { errorKey, speechApi } from '../ipc'
import { isAndroid } from '../useAndroidBack'
import { defaultVoice, sampleFile, VoiceSamples } from './voiceSamples'
import type {
  Delivery,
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
const ratePreference = 'folio.readingRate'
export const readingRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const expressionPreference = 'folio.expressiveDialogue'

export function defaultNarrationOptions(): NarrationOptions {
  let voiceId = defaultVoice
  let rate = 1
  let expressiveDialogue = true
  try {
    const storedRate = Number(localStorage.getItem(ratePreference))
    if (readingRates.includes(storedRate)) rate = storedRate
    expressiveDialogue = localStorage.getItem(expressionPreference) !== 'false'
    const storedVoice = localStorage.getItem(voicePreference)
    if (
      storedVoice &&
      /^(android:|vina:micro:|zerotts:int8:|vieneu:v3(turbo|nano):)/.test(
        storedVoice,
      )
    )
      voiceId = storedVoice
  } catch {
    // The selection still works for this reader if storage is unavailable.
  }
  return {
    rate,
    voiceId,
    expressiveDialogue,
    stopAfterMinutes: null,
    follow: true,
    stopAtChapter: false,
  }
}

export interface NarrationOptions extends SpeechOptions {
  expressiveDialogue: boolean
  follow: boolean
  stopAtChapter: boolean
}

export interface NarrationState {
  status: 'idle' | 'loading' | 'playing' | 'paused'
  sentence: ReaderSentence | null
  voice: SpeechVoice | null
  error: string | null
  progress?: { index: number; total: number } | undefined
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
    previous.expressiveDialogue !== next.expressiveDialogue ||
    previous.stopAfterMinutes !== next.stopAfterMinutes ||
    previous.stopAtChapter !== next.stopAtChapter
  )
}

type NarrationSource =
  | { type: 'book'; cfi: string | undefined; section: number }
  | { type: 'preview' }

interface ClipRange {
  sentence: ReaderSentence
  // UTF-16 offsets in the synthesized text and in the original sentence.
  clipStart: number
  sourceStart: number
}

interface Run {
  id: string
  lifetime: AbortController
  options: NarrationOptions
  chapters: Map<number, Promise<ReaderSentence[]>>
  sentences: Map<string, ClipRange[]>
  iterator: AsyncGenerator<SpeechBatch> | null
  source: NarrationSource
  ready: boolean
  feeding: boolean
  pendingFeed: boolean
  activeClip?: string
  wordRevision: number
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
    wordRevision: 0,
    stopControl: 'cancel',
  }
}

function clipEnd(source: string, offset: number, limit: number) {
  if (source.length - offset <= limit + 12) return source.length
  // Look slightly beyond the target for a natural breath. Avoid stranding
  // a title, a number or a short final phrase in a separate clip.
  const head = source.slice(
    offset,
    Math.min(offset + limit + 17, source.length - 12),
  )
  const minimum = Math.floor(limit * 0.43)
  let clause = -1
  let fallback = -1
  for (
    let i = head.lastIndexOf(' ');
    i >= minimum;
    i = head.lastIndexOf(' ', i - 1)
  ) {
    const left = head.slice(0, i)
    if (!/[\p{L}\p{N}]/u.test(left)) break
    if (!/[\p{L}\p{N}]/u.test(source.slice(offset + i, offset + i + 48)))
      continue
    if (/[,;:!?…—–]["'”’»)\]]*$/u.test(left)) return offset + i
    if (
      clause < 0 &&
      /^(?:nhưng|rồi|bởi vì|vì thế|trong khi|cho đến khi|để rồi|thế nên|vậy mà) /iu.test(
        source.slice(offset + i + 1, offset + i + 18),
      )
    )
      clause = i
    if (
      fallback < 0 &&
      i <= limit &&
      !/(?:^|\s)(?:N\.?\s*X\.?\s*B|PGS|GS|TS|ThS|BS|TP|ĐH|ngày|năm|chương|phần|\d[\d.,:/-]*)\.?$/iu.test(
        left,
      )
    )
      fallback = i
  }
  // Allow a little more synthesis time to finish a continuous thought.
  if (source.length - offset <= limit + 32) return source.length
  if (clause >= 0) return offset + clause
  return fallback < 0 ? source.length : offset + fallback
}

function pauseAfter(text: string, paragraphEnd: boolean, next = '') {
  const tail = text.replace(/["'”’»)\]]+$/u, '')
  // A short exchange needs less recovery time than a long narrative line.
  const breath = Math.min(90, tail.split(' ').length * 5)
  if (/(?:…|\.{3})$/u.test(tail)) return (paragraphEnd ? 445 : 350) + breath
  if (tail.endsWith(':')) return 140
  if (speechStart.test(next) && /[?!！？]$/u.test(tail)) return 220 + breath
  if (paragraphEnd) return (/[.?!。！？]$/u.test(tail) ? 315 : 375) + breath
  if (/[?!！？]$/u.test(tail)) return 235 + breath
  if (/[.。]$/u.test(tail)) return 175 + breath
  if (/[;—–]$/u.test(tail)) return 150
  if (tail.endsWith(',')) return 100
  return 45
}

const speechStart = /^(?:[“«„"]|[—–-]\s)/u
function narrative(text: string) {
  return (
    /[^.]\.$/u.test(text) &&
    !speechStart.test(text) &&
    !/[“”«»"…?!]|:\s[—–-]/u.test(text)
  )
}

// Give the model real sentence context. Keep short groups so the first
// audio arrives quickly and later groups can be made during playback.
function narrationGroup(
  chapter: ReaderSentence[],
  index: number,
  limit: number,
) {
  const first = chapter[index]!
  let text = first.text
  if (!narrative(text) || text.length >= limit) return
  const ranges: ClipRange[] = [
    { sentence: first, clipStart: 0, sourceStart: 0 },
  ]
  for (let i = index + 1; i < Math.min(index + 3, chapter.length); i++) {
    const sentence = chapter[i]!
    if (
      sentence.paragraph !== first.paragraph ||
      !narrative(sentence.text) ||
      text.length + 1 + sentence.text.length > limit
    )
      break
    ranges.push({ sentence, clipStart: text.length + 1, sourceStart: 0 })
    text += ' ' + sentence.text
  }
  if (ranges.length > 1) return { text, ranges }
}
const speechTag =
  /(?:thì thầm|nói khẽ|hỏi khẽ|nói nhỏ|khẽ nói|khẽ hỏi|thủ thỉ|lẩm bẩm|thều thào|nức nở)/iu
const loudTag =
  /(?<!\p{L})(?:reo lên|reo to|quát|hét|gào|thét|kêu to|gọi lớn|lớn tiếng)(?!\p{L})/iu

// Keep the printed sentence intact. Only separate the audio at explicit
// dialogue boundaries, retaining the quotes and all original UTF-16 offsets.
function dialogueParts(
  source: string,
  previous: string,
): { offset: number; text: string; delivery?: Delivery; speaker?: string }[] {
  const lead = source.match(/:\s(?=[“«„"]|[—–-]\s)/u)
  const start =
    lead?.index !== undefined &&
    /[\p{L}\p{N}]/u.test(source.slice(0, lead.index))
      ? lead.index + 2
      : 0
  const line = source.slice(start)
  if (!speechStart.test(line) || !/[\p{L}\p{N}]/u.test(line))
    return [{ offset: 0, text: source }]
  const tag = /(?:[”»"](?:[,;])?|[.!?…,]) (?=(?:[—–-] )?\p{Ll})/gu
  const split = Array.from(line.matchAll(tag)).find(
    (m) =>
      /[”»"]/u.test(m[0]) || /^[—–-] /u.test(line.slice(m.index + m[0].length)),
  )
  const end = split ? start + split.index + split[0].length - 1 : source.length
  if (!/[\p{L}\p{N}]/u.test(source.slice(start, end)))
    return [{ offset: 0, text: source }]
  const leadText = start
    ? source.slice(0, start - 1)
    : previous.endsWith(':')
      ? previous
      : ''
  const after = source.slice(end + 1)
  const context = leadText + ' ' + after
  // Only identify a speaker next to a speech verb. A name inside the
  // quotation is often the person being addressed.
  const speaker = context
    .trim()
    .match(
      /^(?:[—–-]\s*)?([\p{L}]+(?:\s+\p{Lu}[\p{L}]*){0,2})\s+(?:khẽ\s+)?(?:nói|hỏi|đáp|trả lời|thì thầm|reo|gọi|bảo|kể|quát)(?!\p{L})/u,
    )?.[1]
    ?.toLowerCase()
  const delivery: Delivery = speechTag.test(context)
    ? 'soft'
    : loudTag.test(context)
      ? 'strong'
      : 'dialogue'
  return [
    ...(start ? [{ offset: 0, text: leadText }] : []),
    {
      offset: start,
      text: source.slice(start, end),
      delivery,
      ...(speaker && { speaker }),
    },
    ...(after ? [{ offset: end + 1, text: after }] : []),
  ]
}

function expression(options: NarrationOptions, delivery?: Delivery) {
  if (!options.expressiveDialogue) return { delivery: 'neutral' as const }
  return delivery ? { delivery } : {}
}

// The 3D view has no foliate text ranges. It can prime the worker using
// the visible text, but only an exact voice/text cache hit can be replayed.
export function prepare3DPage(page: string, options: NarrationOptions) {
  if (!page || !/^(vina:micro:|zerotts:|vieneu:)/.test(options.voiceId ?? ''))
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
      const masked = prepareSentenceBoundaries(head, 'vi')
      const boundary = new Intl.Segmenter('vi', { granularity: 'sentence' })
        .segment(masked)
        .containing(0)
      const first = head.slice(0, boundary?.segment.length).trim()
      const part = dialogueParts(first, '')[0]!.text
      const text = isAndroid
        ? part.slice(0, 112).replace(/[\uD800-\uDBFF]$/, '')
        : part.slice(0, clipEnd(part, 0, 72))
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

// Android splits audio inside its player. Elsewhere keep the opening short
// and bound later clips so a long sentence doesn't stall the whole queue.
// Keep offsets in UTF-16 for word highlights in the original EPUB sentence.
function* speechParts(
  run: Run,
  chapter: ReaderSentence[],
  start: number,
  opening: boolean,
) {
  let remaining = opening && !isAndroid ? openingSentenceCount : 0
  const speakers = new Map<string, Delivery>()
  let turn: Delivery | undefined
  for (let i = start; i < chapter.length; i++) {
    const sentence = chapter[i]!
    const previous = chapter[i - 1]
    const continuing =
      turn &&
      previous?.paragraph === sentence.paragraph &&
      !/[”»"]$/u.test(previous.text) &&
      !previous.text.endsWith(':') &&
      !speechStart.test(sentence.text)
    const parts = dialogueParts(sentence.text, previous?.text ?? '')
    const line = parts.find((part) => part.delivery)
    if (line) {
      const speaker = line.speaker
      turn =
        (speaker && speakers.get(speaker)) ||
        (turn === 'dialogue' || (!turn && speaker && speakers.size % 2)
          ? 'reply'
          : 'dialogue')
      if (speaker) speakers.set(speaker, turn)
      if (line.delivery === 'dialogue') line.delivery = turn
      if (parts.at(-1) !== line) turn = undefined
    } else if (continuing && turn) {
      parts[0]!.delivery = turn
    } else {
      turn = undefined
    }
    const limit =
      remaining === openingSentenceCount ? 72 : remaining ? 108 : 156
    const group =
      turn || (isAndroid && run.options.voiceId?.startsWith('android:'))
        ? undefined
        : narrationGroup(chapter, i, isAndroid ? 76 : limit)
    if (group) {
      if (remaining) remaining--
      run.sentences.set(sentence.id, group.ranges)
      i += group.ranges.length - 1
      const next = chapter[i + 1]
      yield {
        id: sentence.id,
        text: group.text,
        pauseMs: pauseAfter(
          group.text,
          next?.paragraph !== sentence.paragraph,
          next?.text,
        ),
      }
      continue
    }
    for (const part of parts) {
      let local = 0
      const source = part.text
      do {
        const limit =
          remaining === openingSentenceCount ? 64 : remaining ? 112 : 180
        if (remaining) remaining--
        const end = isAndroid ? source.length : clipEnd(source, local, limit)
        const offset = part.offset + local
        const id = offset ? sentence.id + '#' + offset : sentence.id
        run.sentences.set(id, [{ sentence, sourceStart: offset, clipStart: 0 }])
        const text = source.slice(local, end)
        const paragraphEnd =
          part.offset + end === sentence.text.length &&
          chapter[i + 1]?.paragraph !== sentence.paragraph
        const pauseMs =
          part.delivery &&
          end === source.length &&
          part.offset + end < sentence.text.length
            ? 145
            : pauseAfter(text, paragraphEnd, chapter[i + 1]?.text)
        yield {
          id,
          text,
          pauseMs,
          ...expression(run.options, part.delivery),
        }
        local = end + 1
      } while (local < source.length)
    }
  }
}

export class Narrator {
  #docked = false
  #positions = new WeakMap<ReaderSentence, { index: number; total: number }>()
  #samples = new VoiceSamples()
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
    private title = 'Folio',
  ) {
    const lang = view.book.metadata?.language
    this.#language = (Array.isArray(lang) ? lang[0] : lang) || 'und'
    const { signal } = this.#lifetime
    document.addEventListener(
      'visibilitychange',
      () => {
        clearTimeout(this.#navigationTimer)
        if (document.hidden) {
          this.#cancelPreparation('stop')
          return
        }
        const run = this.#run
        const sentence = this.#state.sentence
        if (run && sentence)
          this.#schedule(run, () => this.#show(run, sentence))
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
    this.#state = state.sentence
      ? { ...state, progress: this.#positions.get(state.sentence) }
      : state
    if (!this.#lifetime.signal.aborted) this.changed(this.#state)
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
    ).then((sentences) => {
      sentences.forEach((sentence, index) =>
        this.#positions.set(sentence, { index, total: sentences.length }),
      )
      return sentences
    })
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
      !/^(vina:micro:|zerotts:|vieneu:)/.test(this.#options.voiceId ?? '')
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
              ? sentences.map(({ text, ...part }) => ({
                  ...part,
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

  get readingBook() {
    return this.#run?.source.type === 'book'
  }

  setDocked(docked: boolean) {
    this.#docked = docked
    clearTimeout(this.#navigationTimer)
    if (docked) void this.#clearWord()
  }

  stopPreview() {
    this.#samples.stop()
    if (this.#run?.source.type === 'preview') this.stop()
  }

  async previewVoice(id: string, done: () => void) {
    this.stopPreview()
    const file = sampleFile(id)
    if (!file) {
      // Imported and device voices only exist on this user's machine.
      return this.preview(
        'Chiều hôm ấy, nắng vàng trải nhẹ trên con đường nhỏ.',
        id,
        done,
      )
    }
    if (this.#state.status === 'loading') this.stop()
    else if (this.#state.status === 'playing') void this.playPause()
    return this.#samples.play(file, done)
  }

  async preview(
    text: string,
    voiceId = this.#options.voiceId,
    done?: () => void,
  ) {
    this.#cancel()
    this.#cancelPreparation('cancel')
    const run = newRun({ ...this.#options, voiceId }, { type: 'preview' })
    if (done)
      run.lifetime.signal.addEventListener('abort', done, { once: true })
    this.#run = run
    this.#publish({ ...idleNarration, status: 'loading' })
    try {
      await this.#begin(run, {
        sentences: dialogueParts(text, '').map((part, i) => ({
          id: 'preview' + i,
          text: part.text,
          pauseMs: pauseAfter(part.text, true),
          ...expression(run.options, part.delivery),
        })),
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
        run.source.type === 'book' ? this.title : null,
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
        run.activeClip = event.id
        run.wordRevision++
        const sentence = run.sentences.get(event.id)?.[0]?.sentence ?? null
        this.#publish({
          status: 'playing',
          sentence,
          voice: event.voice,
          error: null,
        })
        if (sentence) {
          const location = this.view.lastLocation
          if (location) this.savePosition(sentence.id, location)
          if (!document.hidden)
            this.#schedule(run, () => this.#show(run, sentence))
        }
        return
      }
      case 'wordBoundary': {
        if (event.id !== run.activeClip) return
        const part = run.sentences
          .get(event.id)
          ?.filter((range) => range.clipStart <= event.start)
          .at(-1)
        if (!part) return
        const offset = part.sourceStart - part.clipStart
        if (this.#state.sentence !== part.sentence) {
          this.#publish({ ...this.#state, sentence: part.sentence })
          if (!document.hidden)
            this.#schedule(run, () => this.#show(run, part.sentence))
          else if (this.view.lastLocation)
            this.savePosition(part.sentence.id, this.view.lastLocation)
        }
        if (document.hidden || this.#docked) return
        const revision = ++run.wordRevision
        this.#schedule(run, () =>
          this.#showWord(
            run,
            part.sentence,
            offset + event.start,
            offset + event.end,
            revision,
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
    await this.#clearWord()
    // A long line or an attribution can continue on the next page. Let
    // its next word drive navigation instead of going back to the start.
    if (this.#mark === sentence.id || this.#run !== run) return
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
    revision: number,
  ) {
    if (
      this.#run !== run ||
      this.#mark !== sentence.id ||
      run.wordRevision !== revision
    )
      return
    const word = spokenWord(this.view, sentence, start, end)
    const location = this.view.lastLocation
    if (!word || !location) return
    // The overlayer replaces the existing mark by ID. An asynchronous
    // delete here could erase a newer highlight after a page turn.
    const moved = this.#options.follow && !sentenceVisible(word, location.cfi)
    if (moved) await this.#follow(word)
    if (this.#run !== run || run.wordRevision !== revision) return
    this.#word = word
    await this.#paint(word, false, wordId)
    const current = this.view.lastLocation
    if (moved && current && this.#run === run) this.savePosition(word, current)
  }

  #clearWord() {
    if (this.#word) {
      const previous = this.#word
      this.#word = null
      return this.#paint(previous, true, wordId)
    }
  }

  #relocate(location: Relocation) {
    if (document.hidden || this.#docked) return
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
    this.#samples.stop()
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

  async seek(index: number, section: number) {
    const run = this.#run
    if (!run || this.#state.sentence?.index !== section) return
    try {
      const chapter = await this.#chapter(run, section)
      const sentence = chapter[index]
      if (
        this.#run === run &&
        sentence &&
        this.#state.sentence?.index === section
      )
        await this.start(sentence.id, section)
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  async playChapter(href: string) {
    const run = this.#run
    if (!run) return
    try {
      clearTimeout(this.#navigationTimer)
      this.#following++
      await this.view.goTo(href)
      if (this.#run === run) await this.start(this.view.lastLocation?.cfi)
    } catch (error) {
      this.#fail(run, errorKey(error))
    } finally {
      this.#following--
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
      for (
        let section = this.#nextSection(current.index, direction);
        section !== null;
        section = this.#nextSection(section, direction)
      ) {
        const chapter = await this.#chapter(run, section)
        if (this.#run !== run) return
        if (!chapter.length) continue
        const target =
          direction < 0 && unit !== 'chapter' ? chapter.at(-1)! : chapter[0]!
        await this.start(target.id, section)
        return
      }
    } catch (error) {
      this.#fail(run, errorKey(error))
    }
  }

  setOptions(options: NarrationOptions) {
    const previous = this.#options
    this.#options = options
    const voiceChanged = previous.voiceId !== options.voiceId
    const expressionChanged =
      previous.expressiveDialogue !== options.expressiveDialogue
    if (previous.rate !== options.rate) {
      try {
        localStorage.setItem(ratePreference, String(options.rate))
      } catch {
        // Playback also works when local storage is unavailable.
      }
    }
    if (expressionChanged) {
      try {
        localStorage.setItem(
          expressionPreference,
          String(options.expressiveDialogue),
        )
      } catch {
        // Keep the setting for this reader when storage is unavailable.
      }
    }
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
      (voiceChanged ||
        expressionChanged ||
        previous.stopAtChapter !== options.stopAtChapter)
    ) {
      this.#cancelPreparation('cancel')
      this.#schedulePreparation(0)
      return
    }
    if (!run || !playbackChanged(previous, options)) return
    if (run.source.type === 'preview') {
      if (voiceChanged || expressionChanged) this.stop()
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
    this.#samples.stop()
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
    void this.#clearWord()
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

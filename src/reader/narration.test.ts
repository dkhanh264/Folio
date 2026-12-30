import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { View } from '../../vendor/foliate-js/view.js'
import { speechApi } from '../ipc'
import { defaultNarrationOptions, Narrator, prepare3DPage } from './narration'
import { readSectionSentences, spokenWord } from './sentences'

const platform = vi.hoisted(() => ({ isAndroid: true }))
vi.mock('../useAndroidBack', () => platform)
vi.mock('../../vendor/foliate-js/overlayer.js', () => ({ Overlayer: {} }))
vi.mock('../ipc', () => ({
  errorKey: () => 'errors.speechFailed',
  speechApi: {
    prepare: vi.fn(async () => {}),
    start: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    enqueue: vi.fn(async () => {}),
  },
}))
vi.mock('./sentences', () => ({
  firstSentenceAt: (sentences: unknown[]) => (sentences.length ? 0 : -1),
  readSectionSentences: vi.fn(),
  spokenWord: vi.fn(),
  sentenceVisible: () => true,
}))

const chapter = ['Một.', 'Hai.', 'Ba.', 'Bốn.'].map((text, n) => ({
  id: String(n),
  text,
  paragraph: n,
  index: 0,
  chapter: 'Mở đầu',
}))

function setup() {
  const view = Object.assign(new EventTarget(), {
    addAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
    book: { metadata: { language: 'vi' }, sections: [{}, {}] },
    resolveCFI: () => ({ index: 0 }),
    lastLocation: { cfi: 'page1', section: { current: 0 }, reason: 'snap' },
  })
  const changed = vi.fn()
  const save = vi.fn()
  const narrator = new Narrator(
    view as unknown as View,
    changed,
    save,
    'Lều chõng',
  )
  narrator.enablePreparation()
  return { view, narrator, changed, save }
}

describe('offline narration', () => {
  beforeEach(() => {
    platform.isAndroid = true
    vi.useFakeTimers()
    vi.stubGlobal(
      'document',
      Object.assign(new EventTarget(), { hidden: false }),
    )
    vi.mocked(readSectionSentences).mockResolvedValue(chapter)
  })

  it('preserves an explicit choice over the platform default', () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    const { narrator } = setup()
    expect(defaultNarrationOptions().voiceId).toBe('vina:micro:Mai Anh')
    storage.set('folio.readingVoice', 'vina:micro:Trúc Ly')
    expect(defaultNarrationOptions().voiceId).toBe('vina:micro:Trúc Ly')
    storage.set('folio.readingVoice', 'vieneu:v3nano:Mai Anh')
    expect(defaultNarrationOptions().voiceId).toBe('vieneu:v3nano:Mai Anh')
    storage.set('folio.readingVoice', 'zerotts:int8:baotrang')
    expect(defaultNarrationOptions().voiceId).toBe('zerotts:int8:baotrang')
    narrator.setOptions({
      ...defaultNarrationOptions(),
      voiceId: 'zerotts:int8:maichi',
    })
    expect(defaultNarrationOptions().voiceId).toBe('zerotts:int8:maichi')
    narrator.dispose()
  })

  it('previews uninstalled speakers locally and ignores a stale decode', async () => {
    const { narrator } = setup()
    const start = vi.fn()
    const done = vi.fn()
    const decode = vi.fn(async () => ({}))
    let release!: () => void
    decode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({})
        }),
    )
    vi.stubGlobal(
      'AudioContext',
      class {
        close = async () => {}
        resume = async () => {}
        decodeAudioData = decode
        createBufferSource = () => ({ connect: vi.fn(), start })
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(0),
      })),
    )
    const first = narrator.previewVoice('zerotts:int8:maichi', done)
    await vi.advanceTimersByTimeAsync(0)
    await narrator.previewVoice('vieneu:v3nano:Ái Hân', done)
    release()
    await first
    expect(fetch).toHaveBeenLastCalledWith(
      '/voice-samples/aihan.wav',
      expect.anything(),
    )
    expect(start).toHaveBeenCalledTimes(1)
    expect(speechApi.start).not.toHaveBeenCalled()
    expect(done).toHaveBeenCalledTimes(1)
    narrator.dispose()
    expect(done).toHaveBeenCalledTimes(2)
  })

  it('reuses desktop and iPhone openings, preserving text and word offsets', async () => {
    platform.isAndroid = false
    const first = 'Khi trời vừa sáng, chúng tôi đã lên đường,'
    const text =
      first + ' qua con đường nhỏ bên bờ sông để tới ngôi làng ở phía đông.'
    const sentence = { ...chapter[0]!, text }
    vi.mocked(readSectionSentences).mockResolvedValueOnce([
      sentence,
      chapter[1]!,
    ])
    const { narrator, view } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [prepared, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences[0]!.text).toBe(first)
    expect(batch.sentences[0]!.pauseMs).toBe(100)
    expect(batch.sentences[1]!.pauseMs).toBeGreaterThan(315)
    expect(batch.sentences.map((s) => s.text).join(' ')).toBe(text)
    await narrator.start()
    const [session, start, , send] = vi.mocked(speechApi.start).mock.calls[0]!
    expect(session).toBe(prepared)
    expect(start).toEqual(batch)
    const id = start.sentences[1]!.id
    send({
      type: 'sentenceStarted',
      id,
      voice: { id: 'zerotts:int8:maichi', name: 'Mai Chi', language: 'vi-VN' },
    })
    send({ type: 'wordBoundary', id, start: 0, end: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(spokenWord).toHaveBeenCalledWith(
      view,
      sentence,
      first.length + 1,
      first.length + 4,
    )
    expect(
      vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences[0]!.id,
    ).toBe('1')
    narrator.dispose()
  })

  it('finishes uninterrupted openings and splits longer ones before a connective', async () => {
    platform.isAndroid = false
    const opening =
      'Cô bé khẽ bước qua những luống hoa còn đọng sương mai bên lối vào căn nhà nhỏ của bà.'
    const clause = 'Bà đã đứng đợi em bên khung cửa suốt cả buổi chiều hôm ấy'
    const rest =
      'nhưng mãi đến lúc những ngọn đèn trên phố đã bật sáng em mới về tới đầu con đường nhỏ dẫn vào ngôi nhà thân thuộc của hai bà cháu.'
    vi.mocked(readSectionSentences).mockResolvedValueOnce([
      { ...chapter[0]!, text: opening },
      { ...chapter[1]!, text: clause + ' ' + rest },
    ])
    const { narrator } = setup()
    await narrator.start()
    await vi.advanceTimersByTimeAsync(0)
    const batch = vi.mocked(speechApi.start).mock.calls[0]![1]
    expect(batch.sentences.map((s) => s.text)).toEqual([opening, clause])
    expect(
      vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences[0]?.text,
    ).toBe(rest)
    narrator.dispose()
  })

  it('varies pauses across dialogue, suspensions and paragraph boundaries', async () => {
    platform.isAndroid = false
    const lines = [
      'Trời đã tối.',
      '“Ai đấy?”',
      'Tôi chờ…',
      'Không có tiếng đáp.',
      'Sáng hôm sau',
    ]
    vi.mocked(readSectionSentences).mockResolvedValueOnce(
      lines.map((text, i) => ({
        ...chapter[0]!,
        id: String(i),
        text,
        paragraph: i < 4 ? 0 : 1,
      })),
    )
    const { narrator } = setup()
    await narrator.start()
    await vi.advanceTimersByTimeAsync(0)
    const opening = vi.mocked(speechApi.start).mock.calls[0]![1]
    const rest = vi.mocked(speechApi.enqueue).mock.calls[0]![1]
    expect(
      [...opening.sentences, ...rest.sentences].map((s) => s.pauseMs),
    ).toEqual([190, 245, 360, 335, 390])
    narrator.dispose()
  })

  it('remembers neutral dialogue and discards an expressive opening before playback', async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    const text = 'Na thì thầm: “Bố nghe thấy không?”'
    vi.mocked(readSectionSentences).mockResolvedValue([
      { ...chapter[0]!, text },
    ])
    const { narrator } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [id, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences[1]?.delivery).toBe('soft')
    narrator.setOptions({
      ...defaultNarrationOptions(),
      expressiveDialogue: false,
    })
    expect(defaultNarrationOptions().expressiveDialogue).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(speechApi.control).toHaveBeenCalledWith(id, 'cancel')
    await narrator.start()
    const neutral = vi.mocked(speechApi.start).mock.calls[0]![1]
    expect(neutral.sentences).toEqual(
      batch.sentences.map((part) => ({ ...part, delivery: 'neutral' })),
    )
    await narrator.preview(text)
    expect(
      vi
        .mocked(speechApi.start)
        .mock.calls.at(-1)![1]
        .sentences.map((part) => part.delivery),
    ).toEqual(['neutral', 'neutral'])
    narrator.dispose()
  })

  it('keeps a named speaker consistent across replies and multi-sentence dialogue', async () => {
    const lines = [
      'Na nói: “Về thôi.',
      'Trời tối rồi.”',
      'Bố đáp: “Chờ bố nhé.”',
      'Na hỏi: “Bao lâu ạ?”',
    ]
    vi.mocked(readSectionSentences).mockResolvedValueOnce(
      lines.map((text, i) => ({
        ...chapter[i]!,
        text,
        paragraph: Math.max(0, i - 1),
      })),
    )
    const { narrator } = setup()
    await narrator.start()
    await vi.advanceTimersByTimeAsync(0)
    const clips = [
      ...vi.mocked(speechApi.start).mock.calls[0]![1].sentences,
      ...vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences,
    ]
    expect(clips.filter((c) => c.delivery).map((c) => c.delivery)).toEqual([
      'dialogue',
      'dialogue',
      'reply',
      'dialogue',
    ])
    narrator.dispose()
  })

  it('keeps dialogue offsets and drops stale words during a speaker change', async () => {
    platform.isAndroid = false
    const text = 'Mẹ thì thầm: “Con có nghe thấy tiếng sóng không?”'
    const sentence = { ...chapter[0]!, text }
    vi.mocked(readSectionSentences).mockResolvedValueOnce([
      sentence,
      {
        ...chapter[1]!,
        text: '“Có, mẹ ơi!” cô bé reo lên.',
      },
    ])
    const { narrator, view } = setup()
    await narrator.start()
    await vi.advanceTimersByTimeAsync(0)
    const [, batch, , send] = vi.mocked(speechApi.start).mock.calls[0]!
    expect(batch.sentences.map((s) => s.text).join(' ')).toBe(text)
    const [lead, question] = batch.sentences
    expect(lead).toMatchObject({ text: 'Mẹ thì thầm:', pauseMs: 140 })
    expect(question?.delivery).toBe('soft')
    const rest = vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences
    expect(rest[0]).toMatchObject({
      text: '“Có, mẹ ơi!”',
      delivery: 'strong',
      pauseMs: 145,
    })
    expect(rest[1]?.text).toBe('cô bé reo lên.')
    const voice = { id: 'v', name: 'v', language: 'vi' }
    send({ type: 'sentenceStarted', id: question!.id, voice })
    send({ type: 'wordBoundary', id: question!.id, start: 1, end: 4 })
    const pos = question!.text.indexOf('sóng')
    send({ type: 'wordBoundary', id: question!.id, start: pos, end: pos + 4 })
    send({ type: 'wordBoundary', id: lead!.id, start: 0, end: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(spokenWord).toHaveBeenCalledTimes(1)
    expect(spokenWord).toHaveBeenCalledWith(
      view,
      sentence,
      text.indexOf('sóng'),
      text.indexOf('sóng') + 4,
    )
    narrator.dispose()
  })

  it('buffers later clauses without losing text or splitting a publisher name at the target', async () => {
    platform.isAndroid = false
    const text =
      'Ngày hôm ấy, chúng tôi đi qua con đường nhỏ cạnh dòng sông, '.repeat(6) +
      'rồi dừng lại.'
    vi.mocked(readSectionSentences).mockResolvedValueOnce([
      {
        ...chapter[0]!,
        text: 'a'.repeat(60) + ' NXB Kim Đồng vừa cho ra mắt cuốn sách mới.',
      },
      { ...chapter[1]!, text },
    ])
    const { narrator } = setup()
    await narrator.start()
    await vi.advanceTimersByTimeAsync(0)
    const opening = vi.mocked(speechApi.start).mock.calls[0]![1]
    expect(opening.sentences[1]?.text.startsWith('NXB Kim Đồng')).toBe(true)
    expect(opening.sentences[0]?.pauseMs).toBe(45)
    const rest = vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences
    expect(rest.length).toBeGreaterThan(1)
    expect(rest.map((s) => s.text).join(' ')).toBe(text)
    for (const part of rest.slice(0, -1)) {
      expect(part.text.endsWith(',')).toBe(true)
      expect(part.pauseMs).toBe(100)
    }
    expect(rest.at(-1)?.pauseMs).toBeGreaterThan(315)
    narrator.dispose()
  })

  it('reads related sentences in one pass and tracks the original sentence and UTF-16 word', async () => {
    platform.isAndroid = false
    const lines = [
      '📖 Gió đã lặng.',
      'Cô nhìn ra xa.',
      'Trời vừa sáng.',
      'Anh trở về.',
    ]
    const entries = lines.map((text, i) => ({
      ...chapter[i]!,
      id: 'opening-section-' + i,
      text,
      paragraph: i === 3 ? 1 : 0,
    }))
    vi.mocked(readSectionSentences).mockResolvedValueOnce(entries)
    const { narrator, view } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const prepared = vi.mocked(speechApi.prepare).mock.calls[0]![1]
    await narrator.start()
    const [, batch, , send] = vi.mocked(speechApi.start).mock.calls[0]!
    expect(batch.sentences).toEqual(prepared.sentences)
    expect(batch.sentences.map((s) => s.text)).toEqual([
      lines.slice(0, 3).join(' '),
      lines[3],
    ])
    const { id, text } = batch.sentences[0]!
    send({
      type: 'sentenceStarted',
      id,
      voice: { id: 'v', name: 'v', language: 'vi' },
    })
    const start = text.indexOf('nhìn')
    send({ type: 'wordBoundary', id, start, end: start + 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(spokenWord).toHaveBeenLastCalledWith(view, entries[1], 3, 7)
    expect(view.addAnnotation).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: entries[1]!.id }),
    )
    narrator.dispose()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('primes only the settled 3D page and cancels when hidden', async () => {
    platform.isAndroid = false
    const options = defaultNarrationOptions()
    const cancel = prepare3DPage('Trang cũ.', options)
    await vi.advanceTimersByTimeAsync(100)
    cancel?.()
    const dispose = prepare3DPage('NXB. Trẻ giới thiệu. Tiếp theo.', options)
    await vi.advanceTimersByTimeAsync(300)
    expect(speechApi.prepare).toHaveBeenCalledTimes(1)
    const [session, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences[0]!.text).toBe('NXB. Trẻ giới thiệu.')
    expect(speechApi.start).not.toHaveBeenCalled()
    Object.assign(document, { hidden: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(speechApi.control).toHaveBeenCalledWith(session, 'stop')
    dispose?.()
  })

  it('promotes the prepared run and feeds remaining sentences exactly once', async () => {
    const { narrator } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [session, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences.map((s) => s.id)).toEqual(['0', '1'])
    expect(speechApi.start).not.toHaveBeenCalled()
    await narrator.start()
    expect(vi.mocked(speechApi.start).mock.calls[0]!.slice(0, 2)).toEqual([
      session,
      batch,
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(readSectionSentences).toHaveBeenCalledTimes(1)
    expect(speechApi.enqueue).toHaveBeenCalledTimes(1)
    expect(
      vi.mocked(speechApi.enqueue).mock.calls[0]![1].sentences.map((s) => s.id),
    ).toEqual(['2', '3'])
    narrator.dispose()
  })

  it('prepares the first readable section when the cover is empty', async () => {
    vi.mocked(readSectionSentences).mockResolvedValueOnce([])
    const { narrator } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [session, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    await narrator.start()
    expect(vi.mocked(speechApi.start).mock.calls[0]!.slice(0, 2)).toEqual([
      session,
      batch,
    ])
    expect(readSectionSentences).toHaveBeenCalledTimes(2)
    narrator.dispose()
  })

  it('bounds speculative text without cutting a surrogate pair or truncating playback', async () => {
    const prefix = 'a'.repeat(383)
    const text = prefix + '🎵 và lời bài hát.'
    vi.mocked(readSectionSentences).mockResolvedValueOnce([
      { ...chapter[0]!, text },
    ])
    const { narrator } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences[0]!.text).toBe(prefix)
    await narrator.start()
    const [, start] = vi.mocked(speechApi.start).mock.calls[0]!
    expect(start.sentences[0]!.text).toBe(text)
    narrator.dispose()
  })

  it('discards stale preparation when the page or speaker changes', async () => {
    const { view, narrator } = setup()
    await vi.advanceTimersByTimeAsync(200)
    const [first] = vi.mocked(speechApi.prepare).mock.calls[0]!
    for (const cfi of ['page2', 'page3']) {
      view.lastLocation.cfi = cfi
      view.dispatchEvent(
        new CustomEvent('relocate', { detail: view.lastLocation }),
      )
      await vi.advanceTimersByTimeAsync(90)
    }
    await vi.advanceTimersByTimeAsync(200)
    expect(speechApi.control).toHaveBeenCalledWith(first, 'cancel')
    expect(speechApi.prepare).toHaveBeenCalledTimes(2)
    narrator.setOptions({
      ...defaultNarrationOptions(),
      voiceId: 'vieneu:v3nano:Minh Quân',
    })
    await vi.advanceTimersByTimeAsync(200)
    const [next, , options] = vi.mocked(speechApi.prepare).mock.calls[2]!
    expect(options.voiceId).toBe('vieneu:v3nano:Minh Quân')
    await narrator.start()
    expect(vi.mocked(speechApi.start).mock.calls[0]![0]).toBe(next)
    narrator.dispose()
  })

  it('keeps one book session across shelf reflows, pause and return', async () => {
    const { narrator, view, save } = setup()
    await narrator.start()
    const [session, batch, , send] = vi.mocked(speechApi.start).mock.calls[0]!
    narrator.setDocked(true)
    expect(narrator.readingBook).toBe(true)
    view.dispatchEvent(
      new CustomEvent('relocate', {
        detail: { ...view.lastLocation, reason: 'page' },
      }),
    )
    const id = batch.sentences[1]!.id
    send({
      type: 'sentenceStarted',
      id,
      voice: { id: 'v', name: 'V', language: 'vi' },
    })
    send({ type: 'wordBoundary', id, start: 0, end: 2 })
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledWith(chapter[1]!.id, view.lastLocation)
    expect(spokenWord).not.toHaveBeenCalled()
    await narrator.playPause()
    send({ type: 'paused' })
    narrator.setDocked(false)
    await narrator.playPause()
    expect(vi.mocked(speechApi.control).mock.calls).toEqual([
      [session, 'pause'],
      [session, 'resume'],
    ])
    expect(speechApi.start).toHaveBeenCalledTimes(1)
    send({ type: 'ended' })
    expect(narrator.readingBook).toBe(false)
    narrator.dispose()
  })

  it('does not start another render for pause and resume', async () => {
    const { narrator } = setup()
    await narrator.start()
    const [session, , , send] = vi.mocked(speechApi.start).mock.calls[0]!
    await narrator.playPause()
    send({ type: 'paused' })
    await narrator.playPause()
    expect(vi.mocked(speechApi.control).mock.calls).toEqual([
      [session, 'pause'],
      [session, 'resume'],
    ])
    expect(speechApi.start).toHaveBeenCalledTimes(1)
    expect(speechApi.prepare).not.toHaveBeenCalled()
    narrator.dispose()
  })

  it('keeps feeding the player and saves the spoken sentence while hidden', async () => {
    const { view, narrator, changed, save } = setup()
    await narrator.start()
    const [, batch, , send, title] = vi.mocked(speechApi.start).mock.calls[0]!
    expect(title).toBe('Lều chõng')
    Object.assign(document, { hidden: true })
    document.dispatchEvent(new Event('visibilitychange'))
    const id = batch.sentences[1]!.id
    send({
      type: 'sentenceStarted',
      id,
      voice: { id: 'v', name: 'V', language: 'vi' },
    })
    send({ type: 'wordBoundary', id, start: 0, end: 2 })
    send({ type: 'queueLow' })
    await vi.advanceTimersByTimeAsync(100)
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'playing',
        progress: { index: 1, total: 4 },
      }),
    )
    expect(save).toHaveBeenCalledWith(chapter[1]!.id, view.lastLocation)
    expect(view.addAnnotation).not.toHaveBeenCalled()
    expect(speechApi.control).not.toHaveBeenCalled()
    expect(speechApi.enqueue).toHaveBeenCalled()
    Object.assign(document, { hidden: false })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(20)
    expect(view.addAnnotation).toHaveBeenCalled()
    expect(speechApi.start).toHaveBeenCalledTimes(1)
    narrator.dispose()
  })

  it('seeks only in the current chapter and ignores events from the old session', async () => {
    const { narrator, changed } = setup()
    await narrator.start()
    const [session, batch, , send] = vi.mocked(speechApi.start).mock.calls[0]!
    send({
      type: 'sentenceStarted',
      id: batch.sentences[0]!.id,
      voice: { id: 'v', name: 'V', language: 'vi' },
    })
    await narrator.seek(30, 0)
    await narrator.seek(2, 1)
    expect(speechApi.start).toHaveBeenCalledTimes(1)
    await narrator.seek(2, 0)
    expect(speechApi.control).toHaveBeenCalledWith(session, 'cancel')
    expect(speechApi.start).toHaveBeenCalledTimes(2)
    send({ type: 'ended' })
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'loading' }),
    )
    narrator.dispose()
  })

  it('restores the chosen playback rate and ignores invalid stored rates', () => {
    const values = new Map([['folio.readingRate', '-3']])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
    })
    expect(defaultNarrationOptions().rate).toBe(1)
    const { narrator } = setup()
    narrator.setOptions({ ...defaultNarrationOptions(), rate: 1.5 })
    expect(defaultNarrationOptions().rate).toBe(1.5)
    narrator.dispose()
  })

  it('skips system voices and cancels idle work when hidden', async () => {
    const { narrator } = setup()
    narrator.setOptions({
      ...defaultNarrationOptions(),
      voiceId: 'android:test',
    })
    await vi.advanceTimersByTimeAsync(300)
    expect(speechApi.prepare).not.toHaveBeenCalled()
    narrator.setOptions(defaultNarrationOptions())
    await vi.advanceTimersByTimeAsync(200)
    const [session] = vi.mocked(speechApi.prepare).mock.calls[0]!
    Object.assign(document, { hidden: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(200)
    expect(speechApi.control).toHaveBeenCalledWith(session, 'stop')
    narrator.dispose()
  })
})

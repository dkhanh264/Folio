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
  const narrator = new Narrator(view as unknown as View, vi.fn(), vi.fn())
  narrator.enablePreparation()
  return { view, narrator }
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
    const dispose = prepare3DPage('Trang mới. Tiếp theo.', options)
    await vi.advanceTimersByTimeAsync(300)
    expect(speechApi.prepare).toHaveBeenCalledTimes(1)
    const [session, batch] = vi.mocked(speechApi.prepare).mock.calls[0]!
    expect(batch.sentences[0]!.text).toBe('Trang mới.')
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

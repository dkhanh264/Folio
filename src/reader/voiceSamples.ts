import samples from './voiceSamples.json'
import type { SpeechVoice, VoiceLibrary } from '../ipc.generated'

const files: Record<string, string> = samples
export const defaultVoice = 'vina:micro:Mai Anh'

export function sampleFile(id: string) {
  return Object.hasOwn(files, id)
    ? '/voice-samples/' + files[id] + '.wav'
    : null
}

export function voiceEngine(id: string) {
  if (id.startsWith('vina:micro:')) return 'Vina Micro'
  if (id.startsWith('vieneu:v3nano:')) return 'VieNeu Nano'
  if (id.startsWith('vieneu:v3turbo:')) return 'VieNeu Turbo'
  if (id.startsWith('zerotts:int8:')) return 'ZeroTTS'
  return ''
}

function fold(name: string) {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/gu, '')
    .replaceAll('đ', 'd')
}

export function voiceRows(
  library: VoiceLibrary,
  selected: string | null,
  query: string,
) {
  const key = fold(query.trim())
  const rows: { voice: SpeechVoice; bytes?: number }[] = [
    ...library.voices.map((voice) => ({ voice })),
    ...library.downloads,
  ]
  const rank = (id: string) =>
    id === selected
      ? 0
      : id === defaultVoice
        ? 1
        : id.startsWith('android:')
          ? 3
          : 2
  return rows
    .filter(
      ({ voice }) =>
        fold(voice.name).includes(key) ||
        fold(voiceEngine(voice.id)).includes(key),
    )
    .sort(
      (a, b) =>
        rank(a.voice.id) - rank(b.voice.id) ||
        Number(a.bytes !== undefined) - Number(b.bytes !== undefined) ||
        a.voice.name.localeCompare(b.voice.name, 'vi', { numeric: true }),
    )
}

// Keep playback local and independent of any installed TTS model. A cancelled
// decode must never start playing over a newer selection.
export class VoiceSamples {
  #active:
    | { context: AudioContext; abort: AbortController; done: () => void }
    | undefined

  stop() {
    const current = this.#active
    if (!current) return
    this.#active = undefined
    current.abort.abort()
    void current.context.close().catch(() => undefined)
    current.done()
  }

  async play(path: string, done: () => void) {
    this.stop()
    const context = new AudioContext()
    const abort = new AbortController()
    this.#active = { context, abort, done }
    const { signal } = abort
    try {
      const [response] = await Promise.all([
        fetch(path, { signal }),
        context.resume(),
      ])
      if (!response.ok) throw new Error('Missing voice sample')
      const audio = await context.decodeAudioData(await response.arrayBuffer())
      if (signal.aborted) return
      const source = context.createBufferSource()
      source.buffer = audio
      source.connect(context.destination)
      source.onended = () => {
        if (!signal.aborted) this.stop()
      }
      source.start()
    } catch (error) {
      if (!signal.aborted) {
        this.stop()
        throw error
      }
    }
  }
}

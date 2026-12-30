import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import samples from './voiceSamples.json'
import { defaultVoice, sampleFile, voiceRows } from './voiceSamples'

it('defaults to bundled Vina Micro on every reading platform', () => {
  expect(defaultVoice).toBe('vina:micro:Mai Anh')
  expect(sampleFile(defaultVoice)).toBe('/voice-samples/micro-maianh.wav')
})

it('accepts compact names and keeps device voices below the catalog unless selected', () => {
  const phone = {
    id: 'android:en-us-local',
    name: 'English 1',
    language: 'en-US',
  }
  const mai = { id: 'zerotts:int8:maichi', name: 'Mai Chi', language: 'vi-VN' }
  const library = { voices: [phone], downloads: [{ voice: mai, bytes: 31500 }] }
  expect(voiceRows(library, defaultVoice, 'maichi')).toEqual(library.downloads)
  expect(voiceRows(library, defaultVoice, 'zero tts')).toEqual(
    library.downloads,
  )
  expect(voiceRows(library, defaultVoice, '')[0]?.voice).toEqual(mai)
  expect(voiceRows(library, phone.id, '')[0]?.voice).toEqual(phone)
})

it('ships a distinct, playable local WAV for each built-in voice', () => {
  const hashes = new Set<string>()
  for (const id of Object.keys(samples)) {
    const path = sampleFile(id)
    expect(path).toMatch(/^\/voice-samples\/[a-z0-9-]+\.wav$/)
    const data = readFileSync('public' + path)
    expect(data.toString('ascii', 0, 4)).toBe('RIFF')
    expect(data.toString('ascii', 8, 12)).toBe('WAVE')
    expect(data.readUInt32LE(4) + 8).toBe(data.length)
    expect(data.readUInt32LE(24)).toBe(24000)
    expect(data.length).toBeGreaterThan(3 * 48000)
    hashes.add(createHash('sha256').update(data).digest('hex'))
  }
  expect(hashes.size).toBe(69)
  expect(sampleFile('android:device')).toBeNull()
})

it('keeps the active speaker first and matches Vietnamese names without accents', () => {
  const language = 'vi-VN'
  const bao = { id: defaultVoice, name: 'Bảo Trang', language }
  const chi = { id: 'zerotts:int8:maichi', name: 'Mai Chi', language }
  const dang = { id: 'vieneu:v3turbo:Hải Đăng', name: 'Hải Đăng', language }
  const library = { voices: [bao, chi], downloads: [{ voice: dang, bytes: 0 }] }
  expect(voiceRows(library, chi.id, '').map((row) => row.voice)).toEqual([
    chi,
    bao,
    dang,
  ])
  expect(voiceRows(library, chi.id, ' hai dang ')).toEqual(library.downloads)
  expect(voiceRows(library, chi.id, 'bao trang')).toEqual([{ voice: bao }])
})

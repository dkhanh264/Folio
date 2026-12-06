import { EPUB } from '../../vendor/foliate-js/epub.js'
import { readerApi } from '../ipc'
import type { ReaderBook } from '../ipc.generated'

export async function loadEpub(id: string, descriptor: ReaderBook) {
  const sizes = new Map(
    descriptor.entries.map(({ name, size }) => [name, size]),
  )

  async function read(name: string) {
    if (!sizes.has(name)) return null
    const response = await readerApi.entry(id, name)
    return Array.isArray(response)
      ? Uint8Array.from(response)
      : new Uint8Array(response)
  }

  const epub = new EPUB({
    getSize: (name) => sizes.get(name) ?? 0,
    loadText: async (name) => {
      const bytes = await read(name)
      if (!bytes) return null
      const encoding =
        bytes[0] === 255 && bytes[1] === 254
          ? 'utf-16le'
          : bytes[0] === 254 && bytes[1] === 255
            ? 'utf-16be'
            : 'utf-8'
      return new TextDecoder(encoding).decode(bytes)
    },
    loadBlob: async (name, mime) => {
      const bytes = await read(name)
      return bytes ? new Blob([bytes], mime ? { type: mime } : {}) : null
    },
  })

  await epub.init()
  epub.transformTarget.addEventListener('load', (event) => {
    const { detail } = event as CustomEvent<{
      isScript: boolean
      allow: boolean
    }>
    if (detail.isScript) detail.allow = false
  })
  return epub
}

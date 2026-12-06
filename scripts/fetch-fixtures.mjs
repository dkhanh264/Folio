import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

const root = new URL('../fixtures/', import.meta.url)
const books = [
  11, 43, 46, 74, 76, 84, 98, 120, 160, 174, 345, 730, 768, 1184, 1260, 1342,
  1400, 1661, 2600, 2701,
]
const mirror = 'https://gutenberg.pglaf.org/cache/epub/'

function zipHeader(bytes) {
  return (
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
  )
}

await mkdir(root, { recursive: true })
for (const id of books) {
  const name = `pg${id}.epub`
  const target = new URL(name, root)
  const cached = await readFile(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (cached && zipHeader(cached)) continue

  const response = await fetch(`${mirror}${id}/${name}`, {
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(`Gutenberg ${id}: HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!zipHeader(bytes))
    throw new Error(`Gutenberg ${id}: response is not an EPUB archive`)
  const temporary = new URL(`${name}.part`, root)
  await writeFile(temporary, bytes)
  await rename(temporary, target)
  console.log(`${name} (${bytes.length} bytes)`)
  await setTimeout(1200)
}

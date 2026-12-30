import { expect, it, vi } from 'vitest'
import type { EPUB } from '../vendor/foliate-js/epub.js'
import { extractEpubArtwork } from './reader/book3dRenderer'
import { clothCover } from './clothCover'

it('keeps Vietnamese metadata as literal text on the spine-colored jacket', () => {
  const svg = decodeURIComponent(clothCover('Lều chõng', 'A & <B>', '#23445c'))
  expect(svg).toContain('#23445c')
  expect(svg).toContain('Lều chõng')
  expect(svg).toContain('A &amp; &lt;B&gt;')
})

it.each([
  clothCover('Lều chõng', 'Ngô Tất Tố', '#23445c'),
  'data:image/png;base64,AA==',
])(
  'uses the exact shelf image as the 3D front, including custom covers',
  async (front) => {
    const getCover = vi.fn()
    const book = { getCover } as unknown as EPUB
    const art = await extractEpubArtwork(book, front, 'Lều chõng')
    expect(art?.front).toBe(front)
    expect(getCover).not.toHaveBeenCalled()
  },
)

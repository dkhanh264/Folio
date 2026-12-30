import { describe, expect, it } from 'vitest'
import { coverCloth, shelfLayout, spineInk, spineStyle } from './shelfLayout'

describe('shelf layout', () => {
  it.each([
    [320, 1],
    [390, 1],
    [740, 2],
    [1000, 3],
    [1440, 3],
  ])(
    'fits the cabinet at %i pixels without dropping the final book',
    (width, expectedBays) => {
      const { bays, rows, capacity, perBay, post } = shelfLayout(
        width,
        640,
        1000,
      )
      expect(bays).toBe(expectedBays)
      expect(capacity).toBe(perBay * bays)
      expect(rows * capacity).toBeGreaterThanOrEqual(1000)
      expect((rows - 1) * capacity).toBeLessThan(1000)
      if (width < 768)
        expect(capacity * 44 + (bays - 1) * post).toBeLessThanOrEqual(width)
    },
  )

  it('keeps the boards visible when the shelf is empty or filtered', () => {
    const empty = shelfLayout(1050, 595, 0)
    expect(empty.rows * empty.rowHeight).toBeCloseTo(595)
    expect(shelfLayout(1050, 595, 2)).toEqual(empty)
  })
  it('keeps the spines together across the shelf', () => {
    expect(shelfLayout(350, 524, 20).perBay).toBe(7)
    expect(shelfLayout(1320, 700, 20).capacity).toBe(27)
  })
})

describe('cover binding', () => {
  it('uses the dominant jacket color even with a white margin and vivid logo', () => {
    const blue = [23, 53, 109, 255]
    const pixels = new Uint8ClampedArray([
      ...blue,
      ...blue,
      ...blue,
      ...blue,
      255,
      255,
      255,
      255,
      255,
      0,
      0,
      255,
      0,
      255,
      0,
      0,
    ])
    const art = { cloth: coverCloth(pixels), ink: spineInk(pixels) }
    const binding = spineStyle('a', art)
    expect(binding['--leather']).toBe('#17356d')
    expect(binding['--foil']).toBe('#fffbee')
    expect(spineStyle('b', art)['--leather']).toBe(binding['--leather'])
  })

  it('keeps pale monochrome covers light and updates the ink on replacement', () => {
    const cloth = coverCloth(
      new Uint8ClampedArray([
        250, 250, 250, 255, 244, 244, 244, 255, 0, 0, 0, 255,
      ]),
    )
    const pale = spineStyle('a', { cloth, ink: null })
    const dark = spineStyle('a', { cloth: '#151530', ink: null })
    expect(pale['--leather']).toBe('#f7f7f7')
    expect(pale['--foil']).not.toBe(dark['--foil'])
    expect(pale['--trim']).toBe(dark['--trim'])
    expect(pale['--weight']).toBe(dark['--weight'])
  })

  it('falls back to the same cloth for transparent or missing artwork', () => {
    const cloth = coverCloth(new Uint8ClampedArray([255, 0, 0, 0]))
    expect(cloth).toBeNull()
    expect(spineStyle('book', { cloth, ink: null })).toEqual(
      spineStyle('book', null),
    )
  })
})

describe('spineInk', () => {
  it('uses the actual artwork, ignoring transparent areas and pale borders', () => {
    const border = [255, 255, 255, 255, 0, 255, 0, 0]
    const red = spineInk(new Uint8ClampedArray([...border, 210, 40, 40, 255]))
    const blue = spineInk(new Uint8ClampedArray([...border, 40, 40, 210, 255]))
    expect(red).toBe('rgb(127 21 21)')
    expect(blue).toBe('rgb(21 21 127)')
    expect(spineInk(new Uint8ClampedArray([255, 0, 0, 0]))).toBeNull()
  })
})

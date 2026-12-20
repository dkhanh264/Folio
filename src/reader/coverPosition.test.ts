import { describe, expect, it } from 'vitest'
import { advancesCover, containCover, needsFrontPage } from './coverPosition'

describe('first page from the shelf', () => {
  it('keeps an existing EPUB cover as the only cover page', () => {
    expect(needsFrontPage(false, true)).toBe(false)
  })
  it('shows the jacket before a saved passage or a text-only opening', () => {
    expect(needsFrontPage(false, false)).toBe(true)
  })
  it('does not insert a page when changing from 3D', () => {
    expect(needsFrontPage(true, false)).toBe(false)
  })
  it('advances on an upward swipe in Scroll and a leftward swipe in Pages', () => {
    expect(advancesCover('scrolled', 8, -90)).toBe(true)
    expect(advancesCover('paginated', 8, -90)).toBe(false)
    expect(advancesCover('paginated', -90, 8)).toBe(true)
    expect(advancesCover('scrolled', -90, 8)).toBe(false)
  })
  it('ignores taps, backward swipes and mostly horizontal drags in Scroll', () => {
    expect(advancesCover('scrolled', 0, -8)).toBe(false)
    expect(advancesCover('scrolled', 0, 80)).toBe(false)
    expect(advancesCover('scrolled', 110, -50)).toBe(false)
  })
})

describe('transition to the EPUB cover', () => {
  it('matches the actual painted image within a centered desktop column', () => {
    expect(
      containCover({ left: 240, top: 60, width: 600, height: 570 }, 2 / 3),
    ).toEqual({ left: 350, top: 60, width: 380, height: 570 })
  })

  it('preserves the iframe offset and letterboxing on a tall screen', () => {
    expect(
      containCover({ left: 20, top: 35, width: 350, height: 800 }, 0.5),
    ).toEqual({ left: 20, top: 85, width: 350, height: 700 })
  })
})

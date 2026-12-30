/** One fixed pitch keeps the virtual rows aligned with the shelf boards. */
export function shelfLayout(width: number, height: number, count: number) {
  const bays = width < 620 ? 1 : width < 930 ? 2 : 3
  const post = Math.round(Math.min(22, Math.max(12, width / 65)))
  const bayWidth = (width - (bays - 1) * post) / bays
  const perBay = Math.max(
    1,
    Math.floor((bayWidth - 12) / (width < 768 ? 48 : 43)),
  )
  const capacity = perBay * bays
  const visible = Math.max(1, Math.round(height / 228))
  const rowHeight = Math.max(168, height / visible)
  const rows = Math.max(visible, Math.ceil(count / capacity))
  return { bays, perBay, capacity, post, rowHeight, rows }
}

// Keep a stable binding for books with no usable cover.
const bindings = [
  ['#e9dfce', '#353d34'],
  ['#576d5c', '#fff4d3'],
  ['#d4dacc', '#283b30'],
  ['#f4eee4', '#333e36'],
  ['#344d43', '#f8e8bf'],
  ['#cfbcaa', '#3a342e'],
  ['#e3e4db', '#323d37'],
  ['#83917c', '#122018'],
  ['#f0e5d8', '#433930'],
  ['#293c38', '#fff1cd'],
  ['#afbba9', '#243429'],
] as const

/** Group similar hues so a small vivid logo can't outweigh the whole
 * jacket. Keep separate groups for white, gray and black paper. */
function dominantColor(pixels: Uint8ClampedArray, accent: boolean) {
  type Group = { r: number; g: number; b: number; weight: number }
  const groups = new Map<number, Group>()
  let main: Group | undefined
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]! / 255
    if (!alpha) continue
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!
    const high = Math.max(r, g, b)
    const low = Math.min(r, g, b)
    const chroma = high - low
    const lightness = (high + low) / 2
    const key =
      !accent && chroma < 22
        ? 12 + Math.floor(lightness / 52)
        : hueGroup(r, g, b)
    const weight =
      alpha * (accent ? (chroma + 12) ** 2 : 1 + Math.min(chroma / 80, 1.5))
    const group = groups.get(key) ?? { r: 0, g: 0, b: 0, weight: 0 }
    group.r += r * weight
    group.g += g * weight
    group.b += b * weight
    group.weight += weight
    groups.set(key, group)
    if (!main || group.weight > main.weight) main = group
  }
  if (!main) return null
  const { r, g, b, weight } = main
  return [r / weight, g / weight, b / weight]
}

export function coverCloth(pixels: Uint8ClampedArray) {
  const rgb = dominantColor(pixels, false)
  return rgb
    ? '#' +
        rgb
          .map((value) => Math.round(value).toString(16).padStart(2, '0'))
          .join('')
    : null
}

function hueGroup(r: number, g: number, b: number) {
  const hue = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b)
  return (Math.round((hue * 6) / Math.PI) + 12) % 12
}

function luminance(hex: string) {
  const linear = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
}

export function spineStyle(
  id: string,
  art: { cloth: string | null; ink: string | null } | null,
) {
  let hash = 2166136261
  for (const char of id)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0
  const [fallback, foil] = bindings[hash % bindings.length]!
  const cloth = art?.cloth ?? fallback
  const light = luminance(cloth) > 0.18
  return {
    '--leather': cloth,
    '--foil': art?.cloth ? (light ? '#100f0c' : '#fffbee') : foil,
    '--art-ink': art?.ink ?? cloth,
    '--trim': `${(hash >>> 8) % 30}px`,
    '--lettering': 'var(--serif)',
    '--weight': 79 + ((hash >>> 4) % 43),
    '--grain-offset': `${hash % 101}px ${(hash >>> 16) % 193}px`,
    '--band-width': (hash >>> 13) % 3 === 0 ? '4px' : '1px',
    '--stamp': light ? '#70532e' : '#e6c38a',
  }
}

/** A darker accent from the artwork frames the miniature on the spine. */
export function spineInk(pixels: Uint8ClampedArray) {
  const rgb = dominantColor(pixels, true)
  if (!rgb) return null
  const base = Math.min(...rgb)
  const saturation = Math.max(...rgb) - base
  const scale = Math.min(1.25, 106 / Math.max(1, saturation))
  const ink = rgb.map((value) =>
    Math.round((value - base) * scale + base * 0.2 + 13),
  )
  return `rgb(${ink.join(' ')})`
}

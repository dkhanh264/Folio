// Produce one self-contained image for the flight, text layouts and 3D texture.
function escapeText(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function linesFor(title: string) {
  const lines: string[] = []
  let line = ''
  for (const word of title.trim().split(/\s+/u)) {
    if (line && line.length + word.length > 13) {
      lines.push(line)
      line = ''
    }
    line = line ? line + ' ' + word : word
  }
  lines.push(line)
  if (lines.length > 4) lines[3] += '…'
  return lines.slice(0, 4)
}

export function clothCover(title: string, author: string, color: string) {
  const cloth = /^#[0-9a-f]{6}$/i.test(color) ? color : '#243655'
  const channel = (start: number) => parseInt(cloth.slice(start, start + 2), 16)
  const light =
    channel(1) * 0.299 + channel(3) * 0.587 + channel(5) * 0.114 > 130
  const ink = light ? '#1b2921' : '#fffaf0'
  const gold = light ? '#435947' : '#ded4b9'
  const lines = linesFor(title)
  const text = (value: string, y: number, size: number) => {
    const width = value.length * size * 0.56
    const fit =
      width > 865 ? ' textLength="865" lengthAdjust="spacingAndGlyphs"' : ''
    return `<text x="572" y="${y}" font-size="${size}"${fit}>${escapeText(value)}</text>`
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="1600" viewBox="0 0 1120 1600">
    <rect width="1120" height="1600" fill="${cloth}"/>
    <g stroke="${gold}" stroke-width="3" fill="none" opacity=".72">
      <rect x="86" y="74" width="966" height="1452"/>
      <rect x="99" y="87" width="940" height="1426"/>
    </g>
    <g text-anchor="middle" fill="${ink}" font-family="Georgia,serif" font-weight="bold">
      ${lines.map((line, i) => text(line, 460 + (i - (lines.length - 1) / 2) * 134, 115)).join('')}
    </g>
    <g transform="translate(128 763) scale(7.4)" fill="${gold}">
        <circle cx="62" cy="30" r="21" fill="#f4d495" />
        <path d="M0 40 17 28 28 34 46 24 68 39 88 27 103 34 120 20V74H0Z" />
        <path fill="${cloth}" opacity=".6" d="M0 52Q21 34 54 44T120 33V74H0Z" />
        <path fill="${cloth}" d="M0 52Q40 65 70 51T120 49V74H0Z" />
        <path
          d="M0 54Q50 71 95 50M0 50Q22 51 34 46M72 61Q97 50 120 54M27 39Q41 45 57 43"
          stroke="#f9e7b6"
          strokeWidth=".6"
          fill="none"
        />
        <path
          d="M20 14q5 0 7 3 2-4 7-5m-2 8q3-1 6 1 1-3 5-4"
          fill="none"
          stroke="#faedcb"
        />
    </g>
    <g text-anchor="middle" fill="${ink}" font-family="sans-serif">${text(author, 1438, 68)}</g>
  </svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

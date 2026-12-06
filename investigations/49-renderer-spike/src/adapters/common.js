import { COLOURS } from '../data.js'

export const R = 10

// Curvature for each relationship so that parallel and opposing ones fan
// out on both sides of the straight line, and self-loops grow outwards.
// Positive values bend left of the start-to-end direction.
export function curvatures(rels) {
  const groups = new Map()
  for (const r of rels) {
    const key = r.start < r.end ? `${r.start}|${r.end}` : `${r.end}|${r.start}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const out = new Map()
  for (const list of groups.values()) {
    list.forEach((r, i) => {
      if (r.start === r.end) out.set(r.id, 0.6 + i * 0.2)
      else {
        const c = (i - (list.length - 1) / 2) * 0.35
        out.set(r.id, r.start < r.end ? c : -c)
      }
    })
  }
  return out
}

// The custom node drawing every canvas adapter uses: a disc in the first
// label's colour, an outer ring segment per further label, and the caption.
export function drawNode(ctx, node, x, y, scale, selected) {
  const [first, ...rest] = node.labels
  ctx.beginPath()
  ctx.arc(x, y, R, 0, 2 * Math.PI)
  ctx.fillStyle = COLOURS[first] ?? '#999'
  ctx.fill()
  rest.forEach((label, i) => {
    ctx.beginPath()
    ctx.arc(x, y, R + 2 + i * 3, 0, 2 * Math.PI)
    ctx.strokeStyle = COLOURS[label] ?? '#999'
    ctx.lineWidth = 2.5
    ctx.stroke()
  })
  if (selected) {
    ctx.beginPath()
    ctx.arc(x, y, R + 3 + rest.length * 3, 0, 2 * Math.PI)
    ctx.strokeStyle = '#222'
    ctx.lineWidth = 1.5
    ctx.stroke()
  }
  if (scale > 0.6) {
    ctx.font = `${10 / Math.max(scale, 1) + 2}px system-ui, sans-serif`
    ctx.fillStyle = '#222'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText(node.caption, x, y + R + 3 + rest.length * 3)
  }
}

// Cytoscape.js with its WebGL renderer option. Image nodes did not draw in
// this mode, so nodes are plain discs.
import { create as createCanvas } from './cytoscape.js'

export const create = (container, handlers) => createCanvas(container, handlers, { webgl: true, plain: true })

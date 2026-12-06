// G05: a disposable force-directed view of the shared graph model, drawn with
// d3-force and plain SVG. Not the production renderer.
'use strict';

(function () {
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (name, attrs = {}) => {
    const e = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };

  /** Caption: the `name` property if present, else the first label, else the ID. */
  const caption = (n) => (typeof n.properties.name === 'string' ? n.properties.name : n.labels[0] || n.id);

  class GraphView {
    constructor(svg, { onExpand } = {}) {
      this.svg = svg;
      this.onExpand = onExpand;
      this.nodes = new Map();
      this.links = new Map();
      this.svg.replaceChildren();
      const defs = el('defs');
      const marker = el('marker', { id: 'arrow', viewBox: '0 -4 8 8', refX: 18, refY: 0, markerWidth: 8, markerHeight: 8, orient: 'auto' });
      marker.append(el('path', { d: 'M0,-4L8,0L0,4', fill: '#666' }));
      defs.append(marker);
      this.linkLayer = el('g');
      this.nodeLayer = el('g');
      this.svg.append(defs, this.linkLayer, this.nodeLayer);
      const { width, height } = this.size();
      this.simulation = d3.forceSimulation()
        .force('charge', d3.forceManyBody().strength(-250))
        .force('link', d3.forceLink().id((d) => d.id).distance(90))
        .force('center', d3.forceCenter(width / 2, height / 2))
        .force('x', d3.forceX(width / 2).strength(0.03))
        .force('y', d3.forceY(height / 2).strength(0.03))
        .on('tick', () => this.draw());
    }

    size() {
      const box = this.svg.getBoundingClientRect();
      return { width: box.width || 800, height: box.height || 500 };
    }

    /** Add the nodes and relationships of `graph` without moving existing nodes. */
    merge(graph) {
      for (const n of graph.nodes.values()) {
        const existing = this.nodes.get(n.id);
        if (existing) { existing.data = n; continue; }
        const g = el('g', { class: 'node' });
        const circle = el('circle', { r: 12, fill: n.labels.length ? '#6a8fd0' : '#aaa', stroke: '#333' });
        const text = el('text', { x: 15, y: 4, 'font-size': 11 });
        text.textContent = caption(n);
        const title = el('title');
        title.textContent = `${n.labels.join(':') || '(no label)'} ${n.id}`;
        g.append(circle, text, title);
        this.nodeLayer.append(g);
        const node = { id: n.id, data: n, g };
        this.drag(node);
        g.addEventListener('dblclick', () => this.onExpand && this.onExpand(n));
        this.nodes.set(n.id, node);
      }
      for (const r of graph.relationships.values()) {
        if (this.links.has(r.id) || !this.nodes.has(r.start) || !this.nodes.has(r.end)) continue;
        const path = el('path', { fill: 'none', stroke: '#666', 'marker-end': 'url(#arrow)' });
        const label = el('text', { 'font-size': 9, fill: '#555', 'text-anchor': 'middle' });
        label.textContent = r.type;
        this.linkLayer.append(path, label);
        this.links.set(r.id, { id: r.id, source: r.start, target: r.end, data: r, path, label });
      }
      this.assignCurves();
      this.simulation.nodes([...this.nodes.values()]);
      this.simulation.force('link').links([...this.links.values()]);
      this.simulation.alpha(0.6).restart();
    }

    /** Parallel and opposite edges between one pair get distinct curvature. */
    assignCurves() {
      const groups = new Map();
      for (const l of this.links.values()) {
        const s = typeof l.source === 'object' ? l.source.id : l.source;
        const t = typeof l.target === 'object' ? l.target.id : l.target;
        const key = [s, t].sort().join('|');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(l);
      }
      for (const list of groups.values()) {
        list.forEach((l, i) => { l.curve = list.length === 1 ? 0 : (i - (list.length - 1) / 2) * 40; });
      }
    }

    draw() {
      for (const l of this.links.values()) {
        const s = l.source;
        const t = l.target;
        if (s === t) {
          const d = `M${s.x},${s.y - 12} C${s.x + 50},${s.y - 60} ${s.x + 60},${s.y + 10} ${s.x + 12},${s.y}`;
          l.path.setAttribute('d', d);
          l.label.setAttribute('x', s.x + 45);
          l.label.setAttribute('y', s.y - 30);
          continue;
        }
        // Curve offsets are relative to a fixed pair order, so opposite
        // directions bend to opposite sides.
        const flip = s.id < t.id ? 1 : -1;
        const mx = (s.x + t.x) / 2;
        const my = (s.y + t.y) / 2;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const len = Math.hypot(dx, dy) || 1;
        const cx = mx - (dy / len) * l.curve * flip;
        const cy = my + (dx / len) * l.curve * flip;
        l.path.setAttribute('d', `M${s.x},${s.y} Q${cx},${cy} ${t.x},${t.y}`);
        l.label.setAttribute('x', (mx + cx) / 2);
        l.label.setAttribute('y', (my + cy) / 2);
      }
      for (const n of this.nodes.values()) n.g.setAttribute('transform', `translate(${n.x},${n.y})`);
    }

    drag(node) {
      const point = (event) => {
        const box = this.svg.getBoundingClientRect();
        return [event.clientX - box.left, event.clientY - box.top];
      };
      node.g.addEventListener('pointerdown', (event) => {
        node.g.setPointerCapture(event.pointerId);
        this.simulation.alphaTarget(0.3).restart();
        const move = (e) => { [node.fx, node.fy] = point(e); };
        const up = () => {
          this.simulation.alphaTarget(0);
          node.g.removeEventListener('pointermove', move);
          node.g.removeEventListener('pointerup', up);
        };
        node.g.addEventListener('pointermove', move);
        node.g.addEventListener('pointerup', up);
      });
    }

    /** Model counts, for checks: what the view currently holds. */
    stats() {
      const links = [...this.links.values()];
      return {
        nodes: this.nodes.size,
        relationships: links.length,
        selfLoops: links.filter((l) => (l.source.id || l.source) === (l.target.id || l.target)).length,
        curved: links.filter((l) => l.curve !== 0).length,
      };
    }
  }

  window.phase0 = Object.assign(window.phase0 || {}, { GraphView });
})();

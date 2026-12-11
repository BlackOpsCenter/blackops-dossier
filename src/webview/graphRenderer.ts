/**
 * Brain graph renderer: an interactive 3D force-directed graph of a brain.
 *
 * Framework-free on purpose. The same file runs in the BlackOps admin (behind
 * a React wrapper) and in the BlackOps Dossier VS Code webview, so it imports
 * only three.js and d3-force-3d and takes its data as plain objects.
 *
 * Drawing: every node is one instance of a single InstancedMesh and every link
 * is one segment of a single LineSegments buffer, so a frame is two draw calls
 * whatever the brain's size. Labels are HTML, not sprites: text stays crisp at
 * any pixel ratio, has a real minimum size in CSS pixels, wraps instead of
 * truncating, and can be laid out in screen space so labels never overlap.
 *
 * Labels are picked every frame by priority (the selected note and its
 * neighbours first, then the hovered note, then the most connected notes) and
 * placed greedily: a label that would overlap one already placed is skipped.
 * Labels on the far side of the graph are dimmed, and the less important ones
 * hidden. Phones get a smaller label budget than desktops.
 */
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshLambertMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { forceCenter, forceLink, forceManyBody, forceSimulation, type Simulation } from 'd3-force-3d'

export type GraphNodeKind = 'note' | 'tag' | 'cluster' | 'agent'

export interface GraphNodeInput {
  id: string
  kind: GraphNodeKind
  label: string
  degree: number
  size: number
  noteId?: string
  group?: string | null
}

export interface GraphLinkInput {
  source: string
  target: string
  kind: string
  weight: number
}

export interface GraphInput {
  nodes: GraphNodeInput[]
  links: GraphLinkInput[]
}

export interface RendererOptions {
  /** A note (or other node) was clicked or tapped; null when the background was. */
  onSelect?: (node: GraphNodeInput | null) => void
  /** Labels per frame on a wide screen and on a phone-width one. */
  labelBudget?: { wide: number; narrow: number }
}

interface SimNode extends GraphNodeInput {
  x?: number
  y?: number
  z?: number
  vx?: number
  vy?: number
  vz?: number
  index?: number
}

interface SimLink {
  source: string | SimNode
  target: string | SimNode
  kind: string
  weight: number
}

const BACKGROUND = new Color('#060912')
const PALETTE = ['#7dd3fc', '#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#fb7185', '#60a5fa', '#c084fc', '#2dd4bf', '#f97316']
const NOTE_PLAIN = '#cbd5e1'
const TAG_COLOR = '#fbbf24'
const AGENT_COLOR = '#4ade80'
const LINK_COLOR = new Color('#64748b')
const LINK_LIT = new Color('#e2e8f0')
const NARROW_PX = 640
const LABEL_FONT_PX = 12
const LABEL_MAX_W = 170
const LABEL_LINE_H = 15

function hashHue(group: string): string {
  let h = 0
  for (let i = 0; i < group.length; i++) h = (h * 31 + group.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}

export function nodeColor(node: Pick<GraphNodeInput, 'kind' | 'group'>): Color {
  if (node.kind === 'tag') return new Color(TAG_COLOR)
  if (node.kind === 'agent') return new Color(AGENT_COLOR)
  if (node.group) return new Color(hashHue(node.group))
  return new Color(NOTE_PLAIN)
}

export function nodeRadius(node: Pick<GraphNodeInput, 'kind' | 'degree' | 'size'>): number {
  if (node.kind === 'cluster') return 3 + Math.sqrt(node.size) * 1.6
  if (node.kind === 'tag') return 1.6 + Math.sqrt(node.degree) * 0.35
  if (node.kind === 'agent') return 3.2
  return 2 + Math.sqrt(node.degree) * 1.1
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export class BrainGraphRenderer {
  private readonly container: HTMLElement
  private readonly options: RendererOptions
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera: PerspectiveCamera
  private readonly controls: OrbitControls
  private readonly labelLayer: HTMLDivElement
  private readonly raycaster = new Raycaster()
  private readonly pointer = new Vector2()
  private readonly sim: Simulation<SimNode>
  private readonly sphere = new SphereGeometry(1, 18, 14)
  private readonly nodeMaterial = new MeshLambertMaterial({ color: 0xffffff })
  private readonly linkMaterial = new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 })
  private mesh: InstancedMesh | null = null
  private lines: LineSegments | null = null
  private nodes: SimNode[] = []
  private links: SimLink[] = []
  private byId = new Map<string, SimNode>()
  private neighbors = new Map<string, Set<string>>()
  private labels = new Map<string, HTMLDivElement>()
  private labelWidths = new Map<string, number>()
  private measure: CanvasRenderingContext2D | null = null
  private selectedId: string | null = null
  private hoveredId: string | null = null
  private cinematic = false
  private raf = 0
  private disposed = false
  private framed = false
  private settleFrames = 0
  /** Labels only need laying out again when something on screen moved or changed. */
  private labelsDirty = true
  private lastView = ''
  private downAt: { x: number; y: number } | null = null
  private readonly resizeObserver: ResizeObserver
  private readonly tmpMatrix = new Matrix4()
  private readonly tmpVec = new Vector3()
  private readonly tmpColor = new Color()

  constructor(container: HTMLElement, options: RendererOptions = {}) {
    this.container = container
    this.options = options
    const { width, height } = this.size()

    this.renderer = new WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height)
    this.renderer.setClearColor(BACKGROUND, 1)
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.touchAction = 'none'
    container.appendChild(this.renderer.domElement)

    this.labelLayer = document.createElement('div')
    Object.assign(this.labelLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      overflow: 'hidden',
      fontFamily: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    })
    container.appendChild(this.labelLayer)

    this.camera = new PerspectiveCamera(50, width / height, 0.1, 20000)
    this.camera.position.set(0, 0, 400)
    this.scene.add(new AmbientLight(0xffffff, 1.1))
    const key = new DirectionalLight(0xffffff, 1.6)
    key.position.set(1, 1.5, 2)
    this.scene.add(key)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.rotateSpeed = 0.7
    this.controls.autoRotateSpeed = 0.55

    this.sim = forceSimulation<SimNode>([], 3)
      .force('charge', forceManyBody<SimNode>().strength((n) => (n.kind === 'tag' ? -25 : -70)).distanceMax(600))
      .force('center', forceCenter(0, 0, 0))
      .alphaDecay(0.022)
      .velocityDecay(0.35)
      .stop()

    const el = this.renderer.domElement
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('pointerup', this.onPointerUp)
    el.addEventListener('pointermove', this.onPointerMove)
    el.addEventListener('pointerleave', this.onPointerLeave)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.raf = requestAnimationFrame(this.frame)
  }

  /** Load or update the graph. Nodes already on screen keep their place, so a live update drifts in instead of jumping. */
  setData(input: GraphInput): void {
    const previous = this.byId
    const fresh = new Map(input.nodes.map((n) => [n.id, n]))
    const neighbors = new Map<string, Set<string>>()
    for (const id of fresh.keys()) neighbors.set(id, new Set())
    const links: SimLink[] = []
    for (const l of input.links) {
      if (!fresh.has(l.source) || !fresh.has(l.target)) continue
      links.push({ source: l.source, target: l.target, kind: l.kind, weight: l.weight })
      neighbors.get(l.source)!.add(l.target)
      neighbors.get(l.target)!.add(l.source)
    }

    const nodes: SimNode[] = input.nodes.map((n) => {
      const old = previous.get(n.id)
      if (old) return Object.assign(old, n)
      // A new node starts beside a neighbour that is already placed, if it has one.
      const anchor = [...(neighbors.get(n.id) ?? [])].map((id) => previous.get(id)).find(Boolean)
      const spread = anchor ? 12 : 120
      return {
        ...n,
        x: (anchor?.x ?? 0) + (Math.random() - 0.5) * spread,
        y: (anchor?.y ?? 0) + (Math.random() - 0.5) * spread,
        z: (anchor?.z ?? 0) + (Math.random() - 0.5) * spread,
      }
    })

    this.nodes = nodes
    this.links = links
    this.byId = new Map(nodes.map((n) => [n.id, n]))
    this.neighbors = neighbors
    if (this.selectedId && !this.byId.has(this.selectedId)) this.selectedId = null
    if (this.hoveredId && !this.byId.has(this.hoveredId)) this.hoveredId = null
    for (const [id, el] of this.labels) {
      if (!this.byId.has(id)) {
        el.remove()
        this.labels.delete(id)
      }
    }

    this.sim.nodes(nodes)
    this.sim.force(
      'link',
      forceLink<SimNode, SimLink>(links)
        .id((n) => n.id)
        .distance((l) => (l.kind === 'tag' ? 46 : l.kind === 'cluster' ? 90 : 34))
        .strength((l) => (l.kind === 'tag' ? 0.12 : l.kind === 'cluster' ? 0.05 : 0.5))
    )
    const firstLoad = previous.size === 0
    this.sim.alpha(firstLoad ? 1 : 0.35)
    // Settle most of the way before the first paint so it opens as a shape, not an explosion.
    if (firstLoad) this.sim.tick(nodes.length > 1500 ? 60 : 160)
    this.settleFrames = firstLoad ? 240 : 140
    this.rebuildMeshes()
    this.labelsDirty = true
    if (firstLoad) this.framed = false
  }

  /** Spotlight one node and its direct connections (null clears it). */
  select(id: string | null): void {
    this.selectedId = id && this.byId.has(id) ? id : null
    this.paintColors()
    // The selected node is drawn larger, so its matrix changes too.
    this.writePositions()
    this.labelsDirty = true
  }

  /** Slow auto-rotation for screen recording; the host hides its own UI. */
  setCinematic(on: boolean): void {
    this.cinematic = on
    this.controls.autoRotate = on
    this.labelsDirty = true
    if (on) {
      this.hoveredId = null
      this.select(null)
      this.fit(0.82, true)
    }
  }

  /** Frame the whole graph. */
  /**
   * Frame the graph. With orbit, frame it for a full turn around the vertical
   * axis (cinematic auto-rotate), so no side swings out of view.
   */
  fit(fill = 0.9, orbit = false): void {
    if (this.nodes.length === 0) return
    // The host may have just resized the stage (cinematic goes fullscreen), so frame for its new aspect.
    this.resize()
    const dir = this.camera.position.clone().sub(this.controls.target).normalize()
    if (dir.lengthSq() === 0) dir.set(0, 0, 1)
    // Frame what the camera will actually see from this side: the graph's
    // extent across and up the screen, not a sphere around its farthest
    // outlier, which left most of the stage empty.
    const right = new Vector3().crossVectors(this.camera.up, dir)
    if (right.lengthSq() < 1e-9) right.set(1, 0, 0)
    right.normalize()
    const up = new Vector3().crossVectors(dir, right).normalize()

    const center = new Vector3()
    for (const n of this.nodes) center.add(this.tmpVec.set(n.x ?? 0, n.y ?? 0, n.z ?? 0))
    center.divideScalar(this.nodes.length)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const n of this.nodes) {
      const o = this.tmpVec.set(n.x ?? 0, n.y ?? 0, n.z ?? 0).sub(center)
      const x = o.dot(right)
      const y = o.dot(up)
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    // A turning graph stays centered on its middle; a still one on its on-screen box.
    if (!orbit) center.addScaledVector(right, (minX + maxX) / 2)
    center.addScaledVector(up, (minY + maxY) / 2)

    const tanV = Math.tan((this.camera.fov * Math.PI) / 360) * fill
    const tanH = tanV * this.camera.aspect
    let distance = 1
    for (const n of this.nodes) {
      const o = this.tmpVec.set(n.x ?? 0, n.y ?? 0, n.z ?? 0).sub(center)
      const r = nodeRadius(n)
      const y = Math.abs(o.dot(up))
      // Turning about the vertical axis, a node can sit anywhere on a circle
      // of this radius: nearest the camera or farthest to the side.
      const spin = orbit ? Math.hypot(o.dot(right), o.dot(dir)) : 0
      const across = orbit ? spin : Math.abs(o.dot(right))
      const toward = orbit ? spin : o.dot(dir)
      const need = toward + r + Math.max((across + r) / tanH, (y + r) / tanV)
      if (need > distance) distance = need
    }
    this.controls.target.copy(center)
    this.camera.position.copy(center).add(dir.multiplyScalar(distance))
    this.camera.far = distance * 12
    // Keep zoom-out inside the far plane, so the graph never clips away.
    this.controls.maxDistance = distance * 5
    this.camera.updateProjectionMatrix()
    this.controls.update()
  }

  /** A PNG of the current frame (the canvas keeps its drawing buffer for this). */
  snapshot(): string {
    return this.renderer.domElement.toDataURL('image/png')
  }

  dispose(): void {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.resizeObserver.disconnect()
    this.sim.stop()
    const el = this.renderer.domElement
    el.removeEventListener('pointerdown', this.onPointerDown)
    el.removeEventListener('pointerup', this.onPointerUp)
    el.removeEventListener('pointermove', this.onPointerMove)
    el.removeEventListener('pointerleave', this.onPointerLeave)
    this.controls.dispose()
    this.mesh?.dispose()
    this.lines?.geometry.dispose()
    this.sphere.dispose()
    this.nodeMaterial.dispose()
    this.linkMaterial.dispose()
    this.renderer.dispose()
    // Free the WebGL context now: tabs remount this, and browsers cap live contexts.
    this.renderer.forceContextLoss()
    el.remove()
    this.labelLayer.remove()
  }

  private size(): { width: number; height: number } {
    return { width: Math.max(1, this.container.clientWidth), height: Math.max(1, this.container.clientHeight) }
  }

  private resize(): void {
    const { width, height } = this.size()
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height)
    this.labelsDirty = true
  }

  private rebuildMeshes(): void {
    const count = this.nodes.length
    if (!this.mesh || this.mesh.instanceMatrix.count < count) {
      if (this.mesh) {
        this.scene.remove(this.mesh)
        this.mesh.dispose()
      }
      const capacity = Math.max(64, Math.ceil(count * 1.5))
      this.mesh = new InstancedMesh(this.sphere, this.nodeMaterial, capacity)
      this.mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      this.mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
      this.mesh.frustumCulled = false
      this.scene.add(this.mesh)
    }
    this.mesh.count = count

    if (this.lines) {
      this.scene.remove(this.lines)
      this.lines.geometry.dispose()
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.links.length * 6), 3).setUsage(DynamicDrawUsage))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.links.length * 6), 3))
    this.lines = new LineSegments(geometry, this.linkMaterial)
    this.lines.frustumCulled = false
    this.scene.add(this.lines)
    this.paintColors()
    this.writePositions()
  }

  private isLit(id: string): boolean {
    if (!this.selectedId) return true
    return id === this.selectedId || (this.neighbors.get(this.selectedId)?.has(id) ?? false)
  }

  private paintColors(): void {
    if (!this.mesh || !this.lines) return
    const colors = this.mesh.instanceColor!
    this.nodes.forEach((n, i) => {
      const c = nodeColor(n)
      if (!this.isLit(n.id)) c.lerp(BACKGROUND, 0.82)
      else if (n.id === this.selectedId) c.lerp(new Color('#ffffff'), 0.35)
      colors.setXYZ(i, c.r, c.g, c.b)
    })
    colors.needsUpdate = true

    const attr = this.lines.geometry.getAttribute('color') as BufferAttribute
    this.links.forEach((l, i) => {
      const s = typeof l.source === 'string' ? l.source : l.source.id
      const t = typeof l.target === 'string' ? l.target : l.target.id
      let c: Color
      if (!this.selectedId) c = this.tmpColor.copy(LINK_COLOR)
      else if (s === this.selectedId || t === this.selectedId) c = this.tmpColor.copy(LINK_LIT)
      else c = this.tmpColor.copy(LINK_COLOR).lerp(BACKGROUND, 0.88)
      attr.setXYZ(i * 2, c.r, c.g, c.b)
      attr.setXYZ(i * 2 + 1, c.r, c.g, c.b)
    })
    attr.needsUpdate = true
  }

  private writePositions(): void {
    this.labelsDirty = true
    if (!this.mesh || !this.lines) return
    this.nodes.forEach((n, i) => {
      const r = nodeRadius(n) * (n.id === this.selectedId ? 1.35 : n.id === this.hoveredId ? 1.2 : 1)
      this.tmpMatrix.makeScale(r, r, r).setPosition(n.x ?? 0, n.y ?? 0, n.z ?? 0)
      this.mesh!.setMatrixAt(i, this.tmpMatrix)
    })
    this.mesh.instanceMatrix.needsUpdate = true
    this.mesh.computeBoundingSphere()

    const pos = this.lines.geometry.getAttribute('position') as BufferAttribute
    this.links.forEach((l, i) => {
      const s = (typeof l.source === 'string' ? this.byId.get(l.source) : l.source) as SimNode | undefined
      const t = (typeof l.target === 'string' ? this.byId.get(l.target) : l.target) as SimNode | undefined
      pos.setXYZ(i * 2, s?.x ?? 0, s?.y ?? 0, s?.z ?? 0)
      pos.setXYZ(i * 2 + 1, t?.x ?? 0, t?.y ?? 0, t?.z ?? 0)
    })
    pos.needsUpdate = true
  }

  private textWidth(text: string): number {
    const cached = this.labelWidths.get(text)
    if (cached !== undefined) return cached
    if (!this.measure) {
      this.measure = document.createElement('canvas').getContext('2d')
      if (this.measure) this.measure.font = `500 ${LABEL_FONT_PX}px ui-sans-serif, system-ui, sans-serif`
    }
    const w = this.measure ? this.measure.measureText(text).width : text.length * LABEL_FONT_PX * 0.56
    this.labelWidths.set(text, w)
    return w
  }

  private labelFor(id: string): HTMLDivElement {
    let el = this.labels.get(id)
    if (!el) {
      el = document.createElement('div')
      Object.assign(el.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        maxWidth: `${LABEL_MAX_W}px`,
        padding: '1px 6px',
        borderRadius: '6px',
        font: `500 ${LABEL_FONT_PX}px/${LABEL_LINE_H}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
        color: '#f1f5f9',
        background: 'rgba(6, 9, 18, 0.72)',
        textAlign: 'center',
        whiteSpace: 'normal',
        overflowWrap: 'anywhere',
        willChange: 'transform, opacity',
      })
      this.labelLayer.appendChild(el)
      this.labels.set(id, el)
    }
    return el
  }

  /** Choose and place this frame's labels: priority order, no overlaps, far side dimmed. */
  private layoutLabels(): void {
    const { width, height } = this.size()
    const narrow = width < NARROW_PX
    // Cinematic mode keeps only the biggest names, so the shot reads as a brain, not a list.
    const budget = this.cinematic
      ? narrow ? 8 : 14
      : narrow ? (this.options.labelBudget?.narrow ?? 22) : (this.options.labelBudget?.wide ?? 70)
    const target = this.controls.target
    const camDist = this.camera.position.distanceTo(target)

    const pinned = new Set<string>()
    if (this.selectedId) {
      pinned.add(this.selectedId)
      for (const id of this.neighbors.get(this.selectedId) ?? []) pinned.add(id)
    }
    if (this.hoveredId) pinned.add(this.hoveredId)

    const candidates = [...this.nodes].sort((a, b) => {
      const pa = pinned.has(a.id) ? 1 : 0
      const pb = pinned.has(b.id) ? 1 : 0
      if (pa !== pb) return pb - pa
      if (a.id === this.selectedId) return -1
      if (b.id === this.selectedId) return 1
      return b.degree + b.size - (a.degree + a.size)
    })

    const placed: Rect[] = []
    const shown = new Set<string>()
    for (const n of candidates) {
      if (shown.size >= budget && !pinned.has(n.id)) break
      if (this.selectedId && !this.isLit(n.id)) continue
      const p = this.tmpVec.set(n.x ?? 0, n.y ?? 0, n.z ?? 0)
      const depth = this.camera.position.distanceTo(p) - camDist
      p.project(this.camera)
      if (p.z > 1 || p.x < -1.05 || p.x > 1.05 || p.y < -1.05 || p.y > 1.05) continue
      const far = depth > 0
      // Far-side labels: dimmed when they matter, hidden when they do not.
      if (far && !pinned.has(n.id) && shown.size >= budget * 0.6) continue

      const text = n.label
      const textW = Math.min(this.textWidth(text), LABEL_MAX_W - 12)
      const lines = Math.max(1, Math.ceil(this.textWidth(text) / (LABEL_MAX_W - 12)))
      const w = textW + 12
      const h = lines * LABEL_LINE_H + 2
      const sx = (p.x * 0.5 + 0.5) * width
      const sy = (-p.y * 0.5 + 0.5) * height
      // Sit just below the sphere's on-screen edge.
      const pxPerUnit = height / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * Math.max(1, camDist + depth))
      const rect = { x: sx - w / 2, y: sy + nodeRadius(n) * pxPerUnit + 3, w, h }
      if (rect.x < 2 || rect.x + w > width - 2 || rect.y + h > height - 2) continue
      if (placed.some((r) => overlaps(r, rect))) continue
      placed.push(rect)
      shown.add(n.id)

      const el = this.labelFor(n.id)
      if (el.textContent !== text) el.textContent = text
      el.style.transform = `translate(${Math.round(rect.x)}px, ${Math.round(rect.y)}px)`
      el.style.opacity = far ? '0.5' : '1'
      el.style.fontWeight = n.id === this.selectedId ? '700' : '500'
      el.style.display = 'block'
    }
    for (const [id, el] of this.labels) if (!shown.has(id)) el.style.display = 'none'
  }

  private frame = (): void => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.frame)
    if (this.settleFrames > 0 || this.sim.alpha() > 0.01) {
      this.sim.tick()
      this.settleFrames = Math.max(0, this.settleFrames - 1)
      this.writePositions()
    }
    if (!this.framed && this.nodes.length > 0) {
      this.fit()
      this.framed = true
    }
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
    const p = this.camera.position
    const view = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`
    if (this.labelsDirty || view !== this.lastView) {
      this.labelsDirty = false
      this.lastView = view
      this.layoutLabels()
    }
  }

  private pick(clientX: number, clientY: number): SimNode | null {
    if (!this.mesh) return null
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hit = this.raycaster.intersectObject(this.mesh, false)[0]
    if (hit?.instanceId === undefined) return null
    return this.nodes[hit.instanceId] ?? null
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.downAt = { x: e.clientX, y: e.clientY }
  }

  private onPointerUp = (e: PointerEvent): void => {
    const down = this.downAt
    this.downAt = null
    // A drag that orbits the camera is not a click.
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || this.cinematic) return
    const node = this.pick(e.clientX, e.clientY)
    this.select(node?.id ?? null)
    this.options.onSelect?.(node ?? null)
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.cinematic || e.pointerType === 'touch' || this.downAt) return
    const node = this.pick(e.clientX, e.clientY)
    const id = node?.id ?? null
    if (id !== this.hoveredId) {
      this.hoveredId = id
      this.renderer.domElement.style.cursor = id ? 'pointer' : 'grab'
      this.writePositions()
    }
  }

  private onPointerLeave = (): void => {
    if (this.hoveredId) {
      this.hoveredId = null
      this.writePositions()
    }
  }
}

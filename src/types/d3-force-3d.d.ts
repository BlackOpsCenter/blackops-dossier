// d3-force-3d ships no types. This covers only what the brain graph uses.
declare module 'd3-force-3d' {
  export interface SimNode {
    index?: number
    x?: number
    y?: number
    z?: number
    vx?: number
    vy?: number
    vz?: number
    fx?: number | null
    fy?: number | null
    fz?: number | null
  }

  export interface SimLink<N extends SimNode> {
    source: string | N
    target: string | N
    index?: number
  }

  export interface Simulation<N extends SimNode> {
    nodes(): N[]
    nodes(nodes: N[]): this
    alpha(): number
    alpha(alpha: number): this
    alphaMin(min: number): this
    alphaDecay(decay: number): this
    alphaTarget(target: number): this
    velocityDecay(decay: number): this
    force(name: string): unknown
    force(name: string, force: unknown): this
    tick(iterations?: number): this
    stop(): this
    restart(): this
    numDimensions(n: 1 | 2 | 3): this
  }

  export interface LinkForce<N extends SimNode, L extends SimLink<N>> {
    links(links: L[]): this
    id(id: (node: N) => string): this
    distance(distance: number | ((link: L) => number)): this
    strength(strength: number | ((link: L) => number)): this
  }

  export interface ManyBodyForce<N extends SimNode> {
    strength(strength: number | ((node: N) => number)): this
    distanceMax(max: number): this
    theta(theta: number): this
  }

  export interface CenterForce {
    strength(strength: number): this
  }

  export function forceSimulation<N extends SimNode>(nodes?: N[], numDimensions?: 1 | 2 | 3): Simulation<N>
  export function forceLink<N extends SimNode, L extends SimLink<N>>(links?: L[]): LinkForce<N, L>
  export function forceManyBody<N extends SimNode>(): ManyBodyForce<N>
  export function forceCenter(x?: number, y?: number, z?: number): CenterForce
}

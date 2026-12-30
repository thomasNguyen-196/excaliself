// The laid-out scene model, and how it becomes the elements Excalidraw
// stores. Mirrors the editor's own rules for bound text (padding, max width,
// centering) and arrow bindings, so a built scene opens as if it had been
// drawn by hand.

import { createHash, randomBytes, randomInt } from "node:crypto"
import type { SceneElement } from "@/features/collab/protocol"
import type { Box, Point } from "./layout"
import type {
  ConnectorSkeleton,
  DrawingStyle,
  ShapeSkeleton,
  TextSkeleton,
} from "./skeleton"
import { type Font, lineHeight, measureText, wrapText } from "./text"

export type ShapeType = ShapeSkeleton["type"]

// Excalidraw's BOUND_TEXT_PADDING.
export const PADDING = 5
// Excalidraw's getBindingGap for a target with the default stroke width.
const BINDING_GAP = 6

/**
 * An arrow end bound to a shape the way the builder draws it: aimed at the
 * shape's center, stopping at its outline ("orbit"). Excalidraw keeps a
 * center off the exact 0.5 (normalizeFixedPoint).
 */
export const centerBinding = (elementId: string) => ({
  elementId,
  fixedPoint: [0.5001, 0.5001],
  mode: "orbit",
})

export function fixedPointFor(target: Target, pt: Point): [number, number] {
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const round = (n: number) => Math.round(n * 10_000) / 10_000 || 0
  let fx = round(clamp((pt[0] - target.box.x) / (target.box.width || 1)))
  let fy = round(clamp((pt[1] - target.box.y) / (target.box.height || 1)))
  if (fx === 0.5 && fy === 0.5) [fx, fy] = [0.5001, 0.5001]
  return [fx, fy]
}

export function edgeBinding(target: Target, pt: Point) {
  return {
    elementId: target.id,
    fixedPoint: fixedPointFor(target, pt),
    mode: "orbit",
  }
}

/**
 * Keeps an explicit endpoint untouched when it already lies on or outside the
 * target box; if strictly inside, projects it straight along `anchor -> toward`
 * to the box outline + binding gap without pulling toward the shape center.
 */
export function snapExplicitEndpoint(
  target: Target,
  anchor: Point,
  toward: Point,
): Point {
  const { x, y, width, height } = target.box
  const right = x + width
  const bottom = y + height
  if (
    anchor[0] <= x ||
    anchor[0] >= right ||
    anchor[1] <= y ||
    anchor[1] >= bottom
  ) {
    return [anchor[0], anchor[1]]
  }
  const dx = toward[0] - anchor[0]
  const dy = toward[1] - anchor[1]
  const length = Math.hypot(dx, dy)
  if (length === 0) return [anchor[0], anchor[1]]
  const tx =
    dx > 0 ? (right - anchor[0]) / dx : dx < 0 ? (x - anchor[0]) / dx : Infinity
  const ty =
    dy > 0
      ? (bottom - anchor[1]) / dy
      : dy < 0
        ? (y - anchor[1]) / dy
        : Infinity
  const t = Math.min(tx, ty)
  return [
    anchor[0] + dx * t + (dx / length) * BINDING_GAP,
    anchor[1] + dy * t + (dy / length) * BINDING_GAP,
  ]
}

export type Style = DrawingStyle & {
  fontSize?: number
  strokeColor: string
  backgroundColor: string
  strokeStyle: "solid" | "dashed" | "dotted"
  strokeWidth: number
}

export const DEFAULT_STYLE: Style = {
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  strokeStyle: "solid",
  strokeWidth: 2,
}

const CLUSTER_STYLE: Style = {
  ...DEFAULT_STYLE,
  strokeColor: "#868e96",
  backgroundColor: "#f8f9fa",
  strokeStyle: "dashed",
}

export type Label = Font &
  Pick<DrawingStyle, "textAlign" | "opacity" | "roughness" | "fillStyle"> & {
    text: string
    original: string
  }

export type Shape = {
  id: string
  type: ShapeType
  name?: string | null
  box: Box
  positioned: boolean
  label: Label | null
  style: Partial<Style>
  /** Ref of the cluster this sits in. */
  parent: string | null
}

/** A subgraph's titled box. Always laid out, around its members. */
export type ClusterBox = {
  id: string
  /** A cluster binds and draws like a rectangle. */
  type: "rectangle"
  box: Box
  title: Label | null
  /** Ref of the cluster this sits in. */
  parent: string | null
}

/** What an arrow can join: a new shape, a cluster, or a shape already drawn. */
export type Target = { id: string; type: ShapeType; box: Box }

export type Connector = {
  id: string
  index: number
  skeleton: ConnectorSkeleton
  label: Label | null
  from: Target | null
  to: Target | null
  /** Set when the auto-layout routed it. */
  route: Point[] | null
}

export type TextLayout = Label & {
  width: number
  height: number
  autoResize: boolean
}

export type FreeText = {
  id: string
  skeleton: TextSkeleton
  layout: TextLayout
  position: Point | null
}

/** A built element, with the fields every element has typed. */
export type BuiltElement = SceneElement & {
  type: string
  x: number
  y: number
  width: number
  height: number
}

type BoundElement = { id: string; type: "arrow" | "text" }

export function newId(): string {
  return randomBytes(15).toString("base64url")
}

// Excalidraw's getBoundTextMaxWidth / getBoundTextMaxHeight (the same
// formula): the room for a label along one side of a container.
export function textSpace(type: ShapeType, size: number): number {
  if (type === "ellipse")
    return Math.round((size / 2) * Math.SQRT2) - PADDING * 2
  if (type === "diamond") return Math.round(size / 2) - PADDING * 2
  return size - PADDING * 2
}

export function textBox({ layout, position }: FreeText): Box {
  const [x, y] = position ?? [0, 0]
  return { x, y, width: layout.width, height: layout.height }
}

/** The fields every element has, at version 1. */
export function baseElement(
  id: string,
  type: string,
  box: Box,
  style: Partial<Style>,
  links: { roundness: { type: number } | null; boundElements: BoundElement[] },
) {
  const now = Date.now()
  // Only live text carries font and alignment in Excalidraw. Keep explicit
  // defaults for an MCP label added after creation or after a removal.
  const { fontFamily, fontSize, textAlign, layer: stackLayer } = style
  const customData: Record<string, unknown> = {}
  if (type !== "line" && (fontFamily || textAlign))
    customData.mcpLabel = { fontFamily, fontSize, textAlign }
  if (stackLayer) customData.mcpLayer = stackLayer
  return {
    id,
    type,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    angle: style.angle ?? 0,
    strokeColor: style.strokeColor ?? DEFAULT_STYLE.strokeColor,
    backgroundColor: style.backgroundColor ?? DEFAULT_STYLE.backgroundColor,
    fillStyle: style.fillStyle ?? "solid",
    strokeWidth: style.strokeWidth ?? DEFAULT_STYLE.strokeWidth,
    strokeStyle: style.strokeStyle ?? DEFAULT_STYLE.strokeStyle,
    roughness: style.roughness ?? 1,
    opacity: style.opacity ?? 100,
    ...(Object.keys(customData).length > 0 ? { customData } : {}),
    groupIds: style.groupIds ?? [],
    frameId: null,
    index: null,
    roundness: style.roundness === "sharp" ? null : links.roundness,
    // Keep the stroke identical across preview and submission, while ids
    // and version nonces remain unique to each independently built scene.
    seed:
      createHash("sha256")
        .update(`${type}:${box.x},${box.y},${box.width},${box.height}`)
        .digest()
        .readUInt32BE() >>> 1 || 1,
    version: 1,
    versionNonce: randomInt(1, 2 ** 31),
    isDeleted: false,
    boundElements: links.boundElements,
    updated: now,
    created: now,
    link: null,
    locked: style.locked ?? false,
  }
}

function textElement(options: {
  id: string
  box: Box
  label: Label
  strokeColor: string
  containerId: string | null
  textAlign: "left" | "center" | "right"
  verticalAlign: "top" | "middle"
  autoResize: boolean
}) {
  return {
    ...baseElement(
      options.id,
      "text",
      options.box,
      {
        strokeColor: options.strokeColor,
        opacity: options.label.opacity,
        roughness: options.label.roughness,
        fillStyle: options.label.fillStyle,
      },
      { roundness: null, boundElements: [] },
    ),
    fontSize: options.label.fontSize,
    fontFamily: options.label.fontFamily,
    text: options.label.text,
    originalText: options.label.original,
    textAlign: options.textAlign,
    verticalAlign: options.verticalAlign,
    containerId: options.containerId,
    autoResize: options.autoResize,
    lineHeight: lineHeight(options.label),
    labelPosition: null,
    baseFontSize: null,
  }
}

type TextElement = ReturnType<typeof textElement>

/** A container and its label, each pointing at the other. */
function withText<
  Container extends {
    boundElements: BoundElement[]
    customData?: Record<string, unknown>
    groupIds?: string[]
  },
>(container: Container, text: TextElement | null) {
  if (!text) return [container]
  const boundElements = [
    { id: text.id, type: "text" as const },
    ...container.boundElements,
  ]
  const mcpLayer = container.customData?.mcpLayer
  const syncedText = {
    ...text,
    ...(container.groupIds?.length ? { groupIds: container.groupIds } : {}),
    ...(mcpLayer
      ? {
          customData: {
            ...(text as { customData?: Record<string, unknown> }).customData,
            mcpLayer,
          },
        }
      : {}),
  }
  return [{ ...container, boundElements }, syncedText]
}

export function emitShape(shape: Shape, arrows: BoundElement[]) {
  if (shape.type === "frame") {
    const element = {
      ...baseElement(
        shape.id,
        "frame",
        shape.box,
        {
          strokeColor: "#bbb",
          backgroundColor: "transparent",
          ...shape.style,
        },
        { roundness: null, boundElements: arrows },
      ),
      name: shape.name ?? shape.label?.original ?? null,
    }
    return [element]
  }
  if (shape.type === "stickynote") {
    const element = {
      ...baseElement(
        shape.id,
        "stickynote",
        shape.box,
        {
          backgroundColor: "#ffec99",
          ...shape.style,
        },
        { roundness: null, boundElements: arrows },
      ),
      baseHeight: shape.box.height,
    }
    return withText(
      element,
      shape.label && boundText(shape, shape.label, element.strokeColor),
    )
  }
  const roundness =
    shape.type === "ellipse"
      ? null
      : { type: shape.type === "rectangle" ? 3 : 2 }
  const element = baseElement(shape.id, shape.type, shape.box, shape.style, {
    roundness,
    boundElements: arrows,
  })
  return withText(
    element,
    shape.label && boundText(shape, shape.label, element.strokeColor),
  )
}

/** Excalidraw's computeBoundTextPosition: aligned inside the container. */
export function boundText(
  container: Target,
  label: Label,
  strokeColor: string,
  verticalAlign: "top" | "middle" = "middle",
) {
  const { type, box } = container
  const size = measureText(label.text, label)
  let insetX = PADDING
  let insetY = PADDING
  if (type === "ellipse") {
    insetX += (box.width / 2) * (1 - Math.SQRT2 / 2)
    insetY += (box.height / 2) * (1 - Math.SQRT2 / 2)
  } else if (type === "diamond") {
    insetX += box.width / 4
    insetY += box.height / 4
  }
  const textAlign =
    label.textAlign ?? (verticalAlign === "top" ? "left" : "center")
  const slack = textSpace(type, box.width) - size.width
  return textElement({
    id: newId(),
    box: {
      x:
        box.x +
        insetX +
        (textAlign === "left" ? 0 : textAlign === "right" ? slack : slack / 2),
      y:
        box.y +
        insetY +
        (verticalAlign === "top"
          ? 0
          : (textSpace(type, box.height) - size.height) / 2),
      ...size,
    },
    label,
    strokeColor,
    containerId: container.id,
    textAlign,
    verticalAlign,
    autoResize: true,
  })
}

/** A dashed gray box, its title bound at the top. */
export function emitCluster(
  cluster: ClusterBox,
  arrows: BoundElement[],
  style?: DrawingStyle,
) {
  const { id, box, title } = cluster
  return withText(
    baseElement(
      id,
      "rectangle",
      box,
      { ...CLUSTER_STYLE, ...style },
      {
        roundness: { type: 3 },
        boundElements: arrows,
      },
    ),
    title && boundText(cluster, title, "#495057", "top"),
  )
}

export function center({ box }: Target): Point {
  return [box.x + box.width / 2, box.y + box.height / 2]
}

/** Where a ray from the target's center toward `toward` leaves its outline, plus the binding gap. */
export function outlinePoint(target: Target, toward: Point): Point {
  const [cx, cy] = center(target)
  let dx = toward[0] - cx
  const dy = toward[1] - cy
  if (dx === 0 && dy === 0) dx = 1
  const halfWidth = target.box.width / 2
  const halfHeight = target.box.height / 2
  const scale =
    target.type === "ellipse"
      ? 1 / Math.hypot(dx / halfWidth, dy / halfHeight)
      : target.type === "diamond"
        ? 1 / (Math.abs(dx) / halfWidth + Math.abs(dy) / halfHeight)
        : Math.min(halfWidth / Math.abs(dx), halfHeight / Math.abs(dy))
  const length = Math.hypot(dx, dy)
  return [
    cx + dx * scale + (dx / length) * BINDING_GAP,
    cy + dy * scale + (dy / length) * BINDING_GAP,
  ]
}

/** Drops route bends too slight to matter, so most edges come out straight. */
function simplify(points: Point[]): Point[] {
  const kept = [...points]
  for (let index = 1; index < kept.length - 1; ) {
    const [ax, ay] = kept[index - 1]
    const [px, py] = kept[index]
    const [bx, by] = kept[index + 1]
    const length = Math.hypot(bx - ax, by - ay)
    const offLine =
      length === 0
        ? Math.hypot(px - ax, py - ay)
        : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
    if (offLine < 4) kept.splice(index, 1)
    else index++
  }
  return kept
}

function connectorPoints({ skeleton, from, to, route }: Connector): Point[] {
  // Validation guarantees a point wherever there is no shape.
  const anchor = (target: Target | null, point: number[] | undefined): Point =>
    target ? center(target) : [point?.[0] ?? 0, point?.[1] ?? 0]
  if (skeleton.points && skeleton.points.length >= 2) {
    const points = skeleton.points.map(([x, y]): Point => [x, y])
    if (from) points[0] = snapExplicitEndpoint(from, points[0], points[1])
    if (to) {
      points[points.length - 1] = snapExplicitEndpoint(
        to,
        points[points.length - 1],
        points[points.length - 2],
      )
    }
    return points
  }
  let points: Point[]
  if (route) {
    points = simplify(route)
  } else if (from && from === to) {
    // A loop off the top-right corner.
    const { x, y, width, height } = from.box
    points = [
      [x + width * 0.75, y],
      [x + width + 40, y - 40],
      [x + width, y + height * 0.25],
    ]
  } else {
    points = [anchor(from, skeleton.start), anchor(to, skeleton.end)]
  }
  if (from) points[0] = outlinePoint(from, points[1])
  if (to)
    points[points.length - 1] = outlinePoint(to, points[points.length - 2])
  return points
}

// Excalidraw puts an arrow's label on its middle point, or the middle of its
// middle segment.
function midpoint(points: Point[]): Point {
  if (points.length % 2 === 1) return points[Math.floor(points.length / 2)]
  const [ax, ay] = points[points.length / 2 - 1]
  const [bx, by] = points[points.length / 2]
  return [(ax + bx) / 2, (ay + by) / 2]
}

export function emitConnector(connector: Connector) {
  const { skeleton, from, to } = connector
  const points = connectorPoints(connector)
  const [x0, y0] = points[0]
  const local = points.map(([x, y]): Point => [x - x0, y - y0])
  const xs = local.map(([x]) => x)
  const ys = local.map(([, y]) => y)
  const box = {
    x: x0,
    y: y0,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  }
  const isLine = skeleton.type === "line"
  // A line attached to shapes is an arrow without heads: lines can't bind.
  const type = isLine && !from && !to ? "line" : "arrow"
  const elbowed = type === "arrow" && skeleton.elbowed === true
  const hasExplicitPoints = Boolean(
    skeleton.points && skeleton.points.length >= 2,
  )
  const binding = (target: Target | null, pt: Point) =>
    target
      ? hasExplicitPoints
        ? edgeBinding(target, pt)
        : centerBinding(target.id)
      : null

  const element = {
    ...baseElement(connector.id, type, box, skeleton, {
      roundness: elbowed ? null : { type: 2 },
      boundElements: [],
    }),
    points: local,
    startBinding: type === "arrow" ? binding(from, points[0]) : null,
    endBinding:
      type === "arrow" ? binding(to, points[points.length - 1]) : null,
    startArrowhead:
      skeleton.startArrowhead === undefined ? null : skeleton.startArrowhead,
    endArrowhead:
      skeleton.endArrowhead === undefined
        ? isLine
          ? null
          : "arrow"
        : skeleton.endArrowhead,
    ...(type === "arrow" ? { elbowed } : { polygon: false }),
  }
  const { label } = connector
  if (type !== "arrow" || !label) return [element]
  return withText(
    element,
    arrowLabel(connector.id, points, box.width, label, element.strokeColor),
  )
}

/** An arrow's label, on its middle. `points` are absolute. */
export function arrowLabel(
  arrowId: string,
  points: Point[],
  arrowWidth: number,
  label: Label,
  strokeColor: string,
) {
  // Excalidraw's getBoundTextMaxWidth for arrows.
  const maxWidth = Math.max(arrowWidth * 0.7, label.fontSize * 11)
  const text = wrapText(label.original, label, maxWidth)
  const size = measureText(text, label)
  const [mx, my] = midpoint(points)
  return textElement({
    id: newId(),
    box: { x: mx - size.width / 2, y: my - size.height / 2, ...size },
    label: { ...label, text },
    strokeColor,
    containerId: arrowId,
    textAlign: label.textAlign ?? "center",
    verticalAlign: "middle",
    autoResize: true,
  })
}

export function emitFreeText(text: FreeText) {
  const el = textElement({
    id: text.id,
    box: textBox(text),
    label: text.layout,
    strokeColor: text.skeleton.strokeColor ?? DEFAULT_STYLE.strokeColor,
    containerId: null,
    textAlign: text.layout.textAlign ?? "left",
    verticalAlign: "top",
    autoResize: text.layout.autoResize,
  })
  return {
    ...el,
    angle: text.skeleton.angle ?? 0,
    locked: text.skeleton.locked ?? false,
    groupIds: text.skeleton.groupIds ?? [],
    ...(text.skeleton.layer
      ? { customData: { mcpLayer: text.skeleton.layer } }
      : {}),
  }
}

const BASE_62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

/**
 * Fractional indices in array order: "c" and three base-62 digits, an
 * integer key in Excalidraw's scheme. Not the fractional-indexing package:
 * the server bundle would load it from Excalidraw's chunk, and with it
 * Excalidraw, which needs a browser.
 */
export function withIndices<T extends object>(
  elements: T[],
): (T & { index: string })[] {
  return elements.map((element, position) => {
    const digit = (place: number) =>
      BASE_62[Math.floor(position / 62 ** place) % 62]
    return { ...element, index: `c${digit(2)}${digit(1)}${digit(0)}` }
  })
}

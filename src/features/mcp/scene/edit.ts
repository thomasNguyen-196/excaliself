// edit_drawing's planner: turns adds, changes, and removals into the new
// version of every element they touch, checked against the current scene.
// It writes nothing. The member's own tab applies the plan (ADR 0003).

import { randomInt } from "node:crypto"
import { z } from "zod"
import type { SceneElement } from "@/features/collab/protocol"
import type { Revision } from "@/features/drawing-edits/apply"
import { embedLinks, htmlSource, readHtml } from "@/features/embeds/model"
import { buildScene, cleanText, containerSize, type InputRefs } from "./build"
import {
  arrowLabel,
  boundText,
  center,
  centerBinding,
  edgeBinding,
  type Label,
  newId,
  outlinePoint,
  type ShapeType,
  snapExplicitEndpoint,
  type Target,
  textSpace,
} from "./elements"
import { type EmbedPlacement, MAX_EMBED_EDITS, planEmbeds } from "./embeds"
import { type Box, type Point, union } from "./layout"
import {
  angle,
  arrowhead,
  color,
  coordinate,
  drawingStyle,
  type ElementSkeleton,
  fontSize,
  groupIds,
  layer,
  point,
  ref,
  SceneInputError,
  shapeSkeleton,
  size,
  strokeStyle,
  strokeWidth,
} from "./skeleton"
import { FONT_FAMILY, FONT_SIZE, measureText, wrapText } from "./text"

export const elementChange = z.object({
  id: ref.describe("An element id from read_drawing."),
  html: htmlSource
    .optional()
    .describe("Replace the HTML of an existing inline embed."),
  links: embedLinks
    .optional()
    .describe(
      "Replace all button destinations of an HTML embed. Pass [] to clear.",
    ),
  name: z
    .string()
    .max(200)
    .nullable()
    .optional()
    .describe("New title of a frame."),
  label: z
    .string()
    .max(2000)
    .optional()
    .describe('New label of a shape, sticky note or arrow. "" removes it.'),
  text: z
    .string()
    .min(1)
    .max(5000)
    .optional()
    .describe("New text of a text element."),
  x: coordinate
    .optional()
    .describe("New left edge of a shape, text, frame or HTML embed."),
  y: coordinate.optional().describe("New top edge. Leave out to keep it."),
  width: size.optional().describe("Resizes a shape, text, frame or HTML embed."),
  height: size.optional(),
  strokeColor: color.optional(),
  backgroundColor: color.optional().describe("Shapes and sticky notes."),
  strokeStyle: strokeStyle.optional().describe("Shapes and connectors."),
  strokeWidth: strokeWidth.optional(),
  opacity: drawingStyle.shape.opacity,
  roughness: drawingStyle.shape.roughness,
  fillStyle: drawingStyle.shape.fillStyle,
  roundness: drawingStyle.shape.roundness,
  fontSize: fontSize.optional(),
  fontFamily: drawingStyle.shape.fontFamily,
  textAlign: drawingStyle.shape.textAlign,
  startArrowhead: arrowhead.optional().describe("Arrowhead at start (arrows only)."),
  endArrowhead: arrowhead.optional().describe("Arrowhead at end (arrows only)."),
  from: ref
    .nullable()
    .optional()
    .describe("Rebind arrow start to a shape id, or null to detach."),
  to: ref
    .nullable()
    .optional()
    .describe("Rebind arrow end to a shape id, or null to detach."),
  points: z
    .array(point)
    .min(2)
    .max(50)
    .optional()
    .describe("New absolute waypoints [[x, y], ...] of an arrow or line."),
  elbowed: z
    .boolean()
    .optional()
    .describe("Use right-angle elbow routing (arrows only)."),
  angle: angle.optional(),
  locked: z.boolean().optional(),
  groupIds: groupIds.optional(),
  layer: layer.optional(),
})

export type ElementChange = z.infer<typeof elementChange>

export type EditInput = {
  embeds?: EmbedPlacement[]
  add: ElementSkeleton[]
  change: ElementChange[]
  remove: string[]
  rawElements?: Record<string, unknown>[]
}

export type EditPlan = {
  /** Every new and changed element, whole, with its version bumped. */
  elements: SceneElement[]
  /** Element id → the revision this plan was made on, for the stale check. */
  base: Record<string, Revision>
  /** One line per change, for the member to read. */
  changes: string[]
}

type Kind = "embed" | "shape" | "text" | "connector" | "frame" | "stickynote"

const SHAPE_TYPES = new Set(["rectangle", "ellipse", "diamond"])
const TARGET_KINDS = new Set<Kind>(["shape", "embed", "frame", "stickynote"])
const FIELDS: Record<Kind, (keyof ElementChange)[]> = {
  embed: [
    "html",
    "links",
    "x",
    "y",
    "width",
    "height",
    "angle",
    "locked",
    "groupIds",
    "layer",
  ],
  shape: [
    "label",
    "x",
    "y",
    "width",
    "height",
    "strokeColor",
    "backgroundColor",
    "strokeStyle",
    "strokeWidth",
    "opacity",
    "roughness",
    "fillStyle",
    "roundness",
    "fontSize",
    "fontFamily",
    "textAlign",
    "angle",
    "locked",
    "groupIds",
    "layer",
  ],
  text: [
    "text",
    "x",
    "y",
    "width",
    "strokeColor",
    "fontSize",
    "fontFamily",
    "textAlign",
    "opacity",
    "roughness",
    "angle",
    "locked",
    "groupIds",
    "layer",
  ],
  connector: [
    "label",
    "strokeColor",
    "strokeStyle",
    "strokeWidth",
    "opacity",
    "roughness",
    "roundness",
    "fontSize",
    "fontFamily",
    "textAlign",
    "startArrowhead",
    "endArrowhead",
    "from",
    "to",
    "points",
    "elbowed",
    "locked",
    "groupIds",
    "layer",
  ],
  frame: ["name", "x", "y", "width", "height", "locked", "groupIds", "layer"],
  stickynote: [
    "label",
    "x",
    "y",
    "width",
    "height",
    "strokeColor",
    "backgroundColor",
    "opacity",
    "roughness",
    "fontSize",
    "fontFamily",
    "textAlign",
    "angle",
    "locked",
    "groupIds",
    "layer",
  ],
}

const num = (value: unknown, fallback = 0) =>
  typeof value === "number" ? value : fallback
const str = (value: unknown) => (typeof value === "string" ? value : "")

function kindOf(element: SceneElement): Kind | null {
  const type = str(element.type)
  if (readHtml(element)) return "embed"
  if (SHAPE_TYPES.has(type)) return "shape"
  if (type === "frame") return "frame"
  if (type === "stickynote") return "stickynote"
  if (type === "text") return "text"
  if (type === "arrow" || type === "line") return "connector"
  return null
}

const labelDefaults = z.object({
  mcpLabel: shapeSkeleton.pick({
    fontFamily: true,
    fontSize: true,
    textAlign: true,
  }),
})

function fontOf(text: SceneElement | undefined, container?: SceneElement) {
  if (text)
    return {
      fontSize: num(text.fontSize, FONT_SIZE),
      fontFamily: num(text.fontFamily, FONT_FAMILY["hand-drawn"]),
      lineHeight:
        typeof text.lineHeight === "number" ? text.lineHeight : undefined,
      textAlign:
        text.textAlign === "left" || text.textAlign === "right"
          ? text.textAlign
          : "center",
    } as const
  const defaults = labelDefaults.safeParse(container?.customData).data?.mcpLabel
  return {
    fontSize: defaults?.fontSize ?? FONT_SIZE,
    fontFamily: FONT_FAMILY[defaults?.fontFamily ?? "hand-drawn"],
    textAlign: defaults?.textAlign,
  }
}

const boxOf = (element: SceneElement): Box => ({
  x: num(element.x),
  y: num(element.y),
  width: Math.abs(num(element.width)),
  height: Math.abs(num(element.height)),
})

/** Binds and draws like its own type; anything else, like a rectangle. */
const targetOf = (element: SceneElement): Target => ({
  id: element.id,
  type: (SHAPE_TYPES.has(str(element.type))
    ? element.type
    : "rectangle") as ShapeType,
  box: boxOf(element),
})

const boundIdOf = (binding: unknown) =>
  binding && typeof binding === "object" && "elementId" in binding
    ? str(binding.elementId)
    : ""

type BoundRef = { id: string; type: string }
const boundElementsOf = (element: SceneElement): BoundRef[] =>
  Array.isArray(element.boundElements)
    ? (element.boundElements as BoundRef[])
    : []

const pointsOf = (element: SceneElement): Point[] =>
  (Array.isArray(element.points) ? (element.points as Point[]) : []).map(
    ([dx, dy]): Point => [num(element.x) + dx, num(element.y) + dy],
  )

const quote = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim()
  return JSON.stringify(flat.length > 40 ? `${flat.slice(0, 40)}…` : flat)
}

/** Names elements for the change list, from one view of the scene. */
function namer(scene: Map<string, SceneElement>) {
  const labels = new Map<string, string>()
  for (const element of scene.values()) {
    const container = str(element.containerId)
    if (container && !element.isDeleted)
      labels.set(container, str(element.originalText) || str(element.text))
  }
  const short = (id: string) => {
    const element = scene.get(id)
    if (!element) return "a point"
    const label = labels.get(id)
    return label ? quote(label) : str(element.type)
  }
  return (element: SceneElement) => {
    const type = str(element.type)
    if (type === "text")
      return `text ${quote(str(element.originalText) || str(element.text))}`
    if (type === "arrow" || type === "line") {
      const label = labels.get(element.id)
      const from = short(boundIdOf(element.startBinding))
      const to = short(boundIdOf(element.endBinding))
      return `${type} ${from} → ${to}${label ? ` (${quote(label)})` : ""}`
    }
    const label = labels.get(element.id)
    return label ? `${type} ${quote(label)}` : type
  }
}

/**
 * Plans an edit. Throws SceneInputError listing every problem in it. Fills
 * `refs` with where each added element came from, as buildScene does.
 */
export function planEdit(
  scene: readonly SceneElement[],
  input: EditInput,
  refs?: InputRefs,
): EditPlan {
  const live = new Map(
    scene.filter((element) => !element.isDeleted).map((el) => [el.id, el]),
  )
  /** Container id → its bound text. */
  const labels = new Map<string, SceneElement>()
  for (const element of live.values()) {
    const container = str(element.containerId)
    if (container && live.has(container)) labels.set(container, element)
  }
  const describeBefore = namer(live)
  const errors: string[] = []

  const isLabel = (element: SceneElement) => live.has(str(element.containerId))

  const removed = new Set<string>()
  input.remove.forEach((id, index) => {
    const element = live.get(id)
    if (!element) errors.push(`remove[${index}]: no element has id "${id}".`)
    else if (isLabel(element))
      errors.push(
        `remove[${index}]: "${id}" is a label; set its element's label to "" instead.`,
      )
    else removed.add(id)
  })

  let embedCount = input.embeds?.length ?? 0
  const changed = new Set<string>()
  input.change.forEach((change, index) => {
    const where = `change[${index}]`
    const element = live.get(change.id)
    if (!element) {
      errors.push(`${where}: no element has id "${change.id}".`)
      return
    }
    if (changed.has(change.id))
      errors.push(`${where}: "${change.id}" is changed twice.`)
    changed.add(change.id)
    if (removed.has(change.id))
      errors.push(`${where}: "${change.id}" is also removed.`)
    if (isLabel(element)) {
      errors.push(
        `${where}: "${change.id}" is a label; change its element's label instead.`,
      )
      return
    }
    const kind = kindOf(element)
    if (kind === "embed") embedCount++
    if (!kind) {
      errors.push(`${where}: a ${str(element.type)} can only be removed.`)
      return
    }
    const given = (Object.keys(change) as (keyof ElementChange)[]).filter(
      (key) => key !== "id" && change[key] !== undefined,
    )
    if (given.length === 0) errors.push(`${where}: nothing to change.`)
    for (const key of given)
      if (!FIELDS[kind].includes(key))
        errors.push(`${where}: "${key}" doesn't apply to a ${element.type}.`)
    if (change.label !== undefined && element.type === "line")
      errors.push(`${where}: a line can't have a label.`)
    if (change.elbowed !== undefined && element.type === "line")
      errors.push(`${where}: a line can't be elbowed.`)
    if (
      (change.startArrowhead !== undefined ||
        change.endArrowhead !== undefined ||
        change.from !== undefined ||
        change.to !== undefined) &&
      element.type === "line"
    )
      errors.push(`${where}: arrowheads and shape bindings apply to arrows only.`)
    for (const [field, targetId] of [
      ["from", change.from],
      ["to", change.to],
    ] as const) {
      if (typeof targetId !== "string") continue
      const target = live.get(targetId)
      const targetKind = target ? kindOf(target) : null
      if (!target || removed.has(targetId) || !targetKind || !TARGET_KINDS.has(targetKind))
        errors.push(`${where}.${field}: no shape has id "${targetId}".`)
    }
  })
  if (embedCount > MAX_EMBED_EDITS)
    errors.push(`Propose up to ${MAX_EMBED_EDITS} embeds at a time.`)
  if (errors.length > 0) throw new SceneInputError(errors.join("\n"))

  const next = new Map<string, SceneElement>()
  const base: Record<string, Revision> = {}
  const embeds = planEmbeds(input.embeds ?? [], live, removed)
  const created: SceneElement[] = []
  const lines: string[] = []

  /** The working copy of an existing element, bumped once however often it changes. */
  const touch = (id: string): SceneElement => {
    const existing = next.get(id)
    if (existing) return existing
    const current = live.get(id) as SceneElement
    const copy: SceneElement = {
      ...current,
      version: current.version + 1,
      versionNonce: randomInt(1, 2 ** 31),
      updated: Date.now(),
    }
    next.set(id, copy)
    base[id] = { version: current.version, versionNonce: current.versionNonce }
    return copy
  }
  const read = (id: string) => next.get(id) ?? live.get(id)
  const unbind = (container: string, id: string) => {
    const element = touch(container)
    element.boundElements = boundElementsOf(element).filter(
      (bound) => bound.id !== id,
    )
  }

  // A label's text follows its container: re-placed, re-written, or gone.
  const setLabel = (
    container: SceneElement,
    original: string | null,
    place: (label: Label, strokeColor: string) => SceneElement,
    overrides?: {
      fontSize?: number
      fontFamily?: "hand-drawn" | "normal" | "code"
      textAlign?: "left" | "center" | "right"
    },
  ) => {
    // The label as this plan has it so far: new, changed, or gone.
    const text = labels.get(container.id)
    const working = text && (next.get(text.id) ?? text)
    const strokeColor = str(container.strokeColor) || "#1e1e1e"
    if (original === "") {
      if (!text) return
      labels.delete(container.id)
      touch(text.id).isDeleted = true
      unbind(container.id, text.id)
      return
    }
    if (!working && original === null) return
    const baseFont = fontOf(working, container)
    const label: Label = {
      text: original ?? str(working?.text),
      original: original ?? str(working?.originalText),
      ...baseFont,
      ...(overrides?.fontSize !== undefined
        ? { fontSize: overrides.fontSize }
        : {}),
      ...(overrides?.fontFamily !== undefined
        ? { fontFamily: FONT_FAMILY[overrides.fontFamily] }
        : {}),
      ...(overrides?.textAlign !== undefined
        ? { textAlign: overrides.textAlign }
        : {}),
      opacity: num(container.opacity, num(working?.opacity, 100)),
    }
    const placed = place(label, strokeColor)
    if (!text) {
      created.push(placed)
      labels.set(container.id, placed)
      container.boundElements = [
        ...boundElementsOf(container),
        { id: placed.id, type: "text" },
      ]
      return
    }
    Object.assign(live.has(text.id) ? touch(text.id) : text, {
      x: placed.x,
      y: placed.y,
      width: placed.width,
      height: placed.height,
      text: placed.text,
      originalText: placed.originalText,
      fontSize: placed.fontSize,
      fontFamily: placed.fontFamily,
      textAlign: placed.textAlign,
      opacity: placed.opacity,
      strokeColor,
      // An arrow's label is back on its middle, not where a user dragged it.
      labelPosition: null,
    })
  }

  const shapeLabel =
    (shape: SceneElement) => (label: Label, stroke: string) => {
      const target = targetOf(shape)
      const text = wrapText(
        label.original,
        label,
        textSpace(target.type, target.box.width),
      )
      return boundText(
        target,
        { ...label, text },
        stroke,
        labels.get(shape.id)?.verticalAlign === "top" ? "top" : "middle",
      ) as SceneElement
    }
  const connectorLabel =
    (connector: SceneElement) => (label: Label, stroke: string) =>
      arrowLabel(
        connector.id,
        pointsOf(connector),
        Math.abs(num(connector.width)),
        label,
        stroke,
      ) as SceneElement

  for (const id of removed) {
    const element = touch(id)
    lines.push(`Remove ${describeBefore(live.get(id) as SceneElement)}`)
    element.isDeleted = true
    const text = labels.get(id)
    if (text) touch(text.id).isDeleted = true
    for (const binding of [element.startBinding, element.endBinding]) {
      const shape = boundIdOf(binding)
      if (live.has(shape) && !removed.has(shape)) unbind(shape, id)
    }
  }
  // Arrows outlive a removed shape, unbound, as in the editor.
  for (const arrow of live.values()) {
    if (removed.has(arrow.id)) continue
    const start = removed.has(boundIdOf(arrow.startBinding))
    const end = removed.has(boundIdOf(arrow.endBinding))
    if (start) touch(arrow.id).startBinding = null
    if (end) touch(arrow.id).endBinding = null
  }

  const moved = new Set<string>()
  const explicitPath = new Set<string>()
  for (const change of input.change) {
    const original = live.get(change.id) as SceneElement
    const element = touch(change.id)
    const what: string[] = []
    if (change.strokeColor !== undefined)
      element.strokeColor = change.strokeColor
    if (change.backgroundColor !== undefined)
      element.backgroundColor = change.backgroundColor
    if (change.strokeStyle !== undefined)
      element.strokeStyle = change.strokeStyle
    if (change.strokeWidth !== undefined)
      element.strokeWidth = change.strokeWidth
    if (change.opacity !== undefined) element.opacity = change.opacity
    if (change.roughness !== undefined) element.roughness = change.roughness
    if (change.fillStyle !== undefined) element.fillStyle = change.fillStyle
    if (change.roundness !== undefined) {
      element.roundness =
        change.roundness === "sharp"
          ? null
          : { type: element.type === "rectangle" ? 3 : 2 }
    }
    if (change.angle !== undefined) element.angle = change.angle
    if (change.locked !== undefined) element.locked = change.locked
    if (change.groupIds !== undefined) element.groupIds = change.groupIds
    if (
      change.strokeColor !== undefined ||
      change.backgroundColor !== undefined
    )
      what.push("color")
    if (
      change.strokeStyle !== undefined ||
      change.strokeWidth !== undefined ||
      change.opacity !== undefined ||
      change.roughness !== undefined ||
      change.fillStyle !== undefined ||
      change.roundness !== undefined
    )
      what.push("style")
    if (change.angle !== undefined) what.push("rotation")
    if (change.locked !== undefined)
      what.push(change.locked ? "lock" : "unlock")
    if (change.groupIds !== undefined) what.push("group")
    if (change.layer !== undefined) {
      const prevCustom =
        element.customData && typeof element.customData === "object"
          ? (element.customData as Record<string, unknown>)
          : {}
      element.customData = { ...prevCustom, mcpLayer: change.layer }
      element.index = null
      const boundTextEl = labels.get(element.id)
      if (boundTextEl) {
        const textTarget = touch(boundTextEl.id)
        const prevTextCustom =
          textTarget.customData && typeof textTarget.customData === "object"
            ? (textTarget.customData as Record<string, unknown>)
            : {}
        textTarget.customData = { ...prevTextCustom, mcpLayer: change.layer }
        textTarget.index = null
      }
      what.push(`layer (${change.layer})`)
    }
    if (change.x !== undefined || change.y !== undefined) {
      element.x = change.x ?? element.x
      element.y = change.y ?? element.y
      what.push("position")
    }
    if (change.width !== undefined) element.width = change.width
    if (change.height !== undefined) element.height = change.height
    if (change.width !== undefined || change.height !== undefined)
      what.push("size")
    const label =
      change.label === undefined ? null : cleanText(change.label) || ""
    if (change.label !== undefined) what.push("label")
    const hasTypography =
      change.fontSize !== undefined ||
      change.fontFamily !== undefined ||
      change.textAlign !== undefined
    if (hasTypography) what.push("typography")
    const typographyOverrides = hasTypography
      ? {
          fontSize: change.fontSize,
          fontFamily: change.fontFamily,
          textAlign: change.textAlign,
        }
      : undefined

    switch (kindOf(original)) {
      case "embed": {
        if (what.includes("position") || what.includes("size"))
          moved.add(element.id)
        if (change.html !== undefined || change.links !== undefined) {
          const html = change.html ?? readHtml(original)
          if (html) embeds.setContent(element, html, change.links)
        }
        if (change.html !== undefined) what.push("HTML")
        if (change.links !== undefined) what.push("button destinations")
        break
      }
      case "frame": {
        if (change.name !== undefined) {
          element.name = change.name
          what.push("name")
        }
        if (what.includes("position") || what.includes("size"))
          moved.add(element.id)
        break
      }
      case "stickynote":
      case "shape": {
        if (hasTypography) {
          const prevCustom =
            element.customData && typeof element.customData === "object"
              ? (element.customData as Record<string, unknown>)
              : {}
          const prevLabel =
            prevCustom.mcpLabel && typeof prevCustom.mcpLabel === "object"
              ? (prevCustom.mcpLabel as Record<string, unknown>)
              : {}
          element.customData = {
            ...prevCustom,
            mcpLabel: {
              ...prevLabel,
              ...(change.fontSize !== undefined
                ? { fontSize: change.fontSize }
                : {}),
              ...(change.fontFamily !== undefined
                ? { fontFamily: change.fontFamily }
                : {}),
              ...(change.textAlign !== undefined
                ? { textAlign: change.textAlign }
                : {}),
            },
          }
        }
        // A label that no longer fits grows the shape, as in create_drawing.
        const text = label ?? str(labels.get(element.id)?.originalText)
        if (text) {
          const type = targetOf(element).type
          const baseFont = fontOf(labels.get(element.id), element)
          const font = {
            ...baseFont,
            ...(change.fontSize !== undefined
              ? { fontSize: change.fontSize }
              : {}),
            ...(change.fontFamily !== undefined
              ? { fontFamily: FONT_FAMILY[change.fontFamily] }
              : {}),
          }
          const wrapped = wrapText(
            text,
            font,
            textSpace(type, num(element.width)),
          )
          const needed = containerSize(type, measureText(wrapped, font).height)
          if (needed > num(element.height)) element.height = needed
        }
        if (element.type === "stickynote") element.baseHeight = element.height
        const geometry =
          what.includes("position") ||
          what.includes("size") ||
          num(element.height) !== num(original.height)
        if (geometry) moved.add(element.id)
        if (
          label !== null ||
          geometry ||
          change.strokeColor !== undefined ||
          change.opacity !== undefined ||
          hasTypography
        )
          setLabel(element, label, shapeLabel(element), typographyOverrides)
        break
      }
      case "text": {
        if (change.fontSize !== undefined) element.fontSize = change.fontSize
        if (change.fontFamily !== undefined)
          element.fontFamily = FONT_FAMILY[change.fontFamily]
        if (change.textAlign !== undefined) element.textAlign = change.textAlign
        if (change.width !== undefined) element.autoResize = false
        if (change.text !== undefined || hasTypography || change.width !== undefined) {
          const text =
            change.text !== undefined
              ? cleanText(change.text)
              : str(element.originalText) || str(element.text)
          const font = fontOf(element)
          const wrapped =
            element.autoResize === false
              ? wrapText(text, font, num(element.width))
              : text
          const measured = measureText(wrapped, font)
          Object.assign(element, {
            text: wrapped,
            originalText: text,
            height: measured.height,
            ...(element.autoResize === false ? {} : { width: measured.width }),
          })
          if (change.text !== undefined) what.push("text")
        }
        break
      }
      case "connector": {
        if (change.startArrowhead !== undefined) {
          element.startArrowhead = change.startArrowhead
          what.push("arrowheads")
        }
        if (change.endArrowhead !== undefined) {
          element.endArrowhead = change.endArrowhead
          if (!what.includes("arrowheads")) what.push("arrowheads")
        }
        if (change.from !== undefined) {
          const prevStart = boundIdOf(element.startBinding)
          if (prevStart && live.has(prevStart) && !removed.has(prevStart))
            unbind(prevStart, element.id)
          if (change.from === null) {
            element.startBinding = null
          } else {
            element.startBinding = centerBinding(change.from)
            const target = touch(change.from)
            target.boundElements = [
              ...boundElementsOf(target),
              { id: element.id, type: "arrow" },
            ]
          }
          what.push("binding")
        }
        if (change.to !== undefined) {
          const prevEnd = boundIdOf(element.endBinding)
          if (prevEnd && live.has(prevEnd) && !removed.has(prevEnd))
            unbind(prevEnd, element.id)
          if (change.to === null) {
            element.endBinding = null
          } else {
            element.endBinding = centerBinding(change.to)
            const target = touch(change.to)
            target.boundElements = [
              ...boundElementsOf(target),
              { id: element.id, type: "arrow" },
            ]
          }
          if (!what.includes("binding")) what.push("binding")
        }
        if (change.elbowed !== undefined) {
          element.elbowed = change.elbowed
          element.roundness = change.elbowed ? null : { type: 2 }
          what.push("routing")
        }
        const rebindMoved =
          (change.from !== undefined || change.to !== undefined) &&
          change.points === undefined
        if (change.points !== undefined || rebindMoved) {
          const pts =
            change.points !== undefined
              ? change.points.map(([x, y]): Point => [x, y])
              : pointsOf(element)
          if (pts.length >= 2) {
            const startId = boundIdOf(element.startBinding)
            const endId = boundIdOf(element.endBinding)
            const start =
              live.has(startId) && !removed.has(startId)
                ? targetOf(read(startId) as SceneElement)
                : null
            const end =
              live.has(endId) && !removed.has(endId)
                ? targetOf(read(endId) as SceneElement)
                : null
            if (change.points !== undefined) {
              if (start) pts[0] = snapExplicitEndpoint(start, pts[0], pts[1])
              if (end) {
                pts[pts.length - 1] = snapExplicitEndpoint(
                  end,
                  pts[pts.length - 1],
                  pts[pts.length - 2],
                )
              }
              if (start) element.startBinding = edgeBinding(start, pts[0])
              if (end)
                element.endBinding = edgeBinding(end, pts[pts.length - 1])
            } else if (pts.length === 2) {
              const startAt = start ? center(start) : pts[0]
              const endAt = end ? center(end) : pts[1]
              if (start) pts[0] = outlinePoint(start, endAt)
              if (end) pts[1] = outlinePoint(end, startAt)
            } else {
              if (start) pts[0] = outlinePoint(start, pts[1])
              if (end)
                pts[pts.length - 1] = outlinePoint(end, pts[pts.length - 2])
            }
            const [x0, y0] = pts[0]
            const local = pts.map(([x, y]): Point => [x - x0, y - y0])
            const xs = local.map(([x]) => x)
            const ys = local.map(([, y]) => y)
            Object.assign(element, {
              x: x0,
              y: y0,
              width: Math.max(...xs) - Math.min(...xs),
              height: Math.max(...ys) - Math.min(...ys),
              points: local,
            })
            explicitPath.add(element.id)
            if (change.points !== undefined) what.push("path")
          }
        }
        if (
          label !== null ||
          change.strokeColor !== undefined ||
          change.opacity !== undefined ||
          change.points !== undefined ||
          rebindMoved ||
          hasTypography
        )
          setLabel(
            element,
            label,
            connectorLabel(element),
            typographyOverrides,
          )
        break
      }
    }
    lines.push(`Change ${describeBefore(original)}: ${what.join(", ")}`)
  }

  // Arrows bound to a moved shape follow it, straight from outline to outline.
  for (const arrow of live.values()) {
    if (
      removed.has(arrow.id) ||
      explicitPath.has(arrow.id) ||
      str(arrow.type) !== "arrow"
    )
      continue
    const current = read(arrow.id) as SceneElement
    const startId = boundIdOf(current.startBinding)
    const endId = boundIdOf(current.endBinding)
    if (!moved.has(startId) && !moved.has(endId)) continue
    // A loop on one shape keeps its form and moves along with it.
    if (startId === endId) {
      const before = boxOf(live.get(startId) as SceneElement)
      const after = boxOf(read(startId) as SceneElement)
      const element = touch(arrow.id)
      element.x = num(element.x) + after.x - before.x
      element.y = num(element.y) + after.y - before.y
      setLabel(element, null, connectorLabel(element))
      continue
    }
    const points = pointsOf(current)
    const start = live.has(startId)
      ? targetOf(read(startId) as SceneElement)
      : null
    const end = live.has(endId) ? targetOf(read(endId) as SceneElement) : null
    const element = touch(arrow.id)
    if (points.length > 2) {
      const updated = points.map(([x, y]): Point => [x, y])
      if (start && moved.has(startId))
        updated[0] = outlinePoint(start, updated[1])
      if (end && moved.has(endId))
        updated[updated.length - 1] = outlinePoint(
          end,
          updated[updated.length - 2],
        )
      const [x0, y0] = updated[0]
      const local = updated.map(([x, y]): Point => [x - x0, y - y0])
      const xs = local.map(([x]) => x)
      const ys = local.map(([, y]) => y)
      Object.assign(element, {
        x: x0,
        y: y0,
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
        points: local,
      })
    } else {
      const startAt = start ? center(start) : (points[0] ?? [0, 0])
      const endAt = end ? center(end) : (points.at(-1) ?? [0, 0])
      const from = start ? outlinePoint(start, endAt) : startAt
      const to = end ? outlinePoint(end, startAt) : endAt
      Object.assign(element, {
        x: from[0],
        y: from[1],
        width: Math.abs(to[0] - from[0]),
        height: Math.abs(to[1] - from[1]),
        points: [
          [0, 0],
          [to[0] - from[0], to[1] - from[1]],
        ],
        // The new route aims at each shape's center, whatever it did before.
        ...(start ? { startBinding: centerBinding(start.id) } : {}),
        ...(end ? { endBinding: centerBinding(end.id) } : {}),
      })
    }
    setLabel(element, null, connectorLabel(element))
  }

  // Added last, so new arrows join shapes where they now are.
  const targets = new Map<string, Target>()
  let bounds: Box | null = null
  for (const id of live.keys()) {
    if (removed.has(id)) continue
    const element = read(id) as SceneElement
    const box = boxOf(element)
    bounds = bounds ? union(bounds, box) : box
    const kind = kindOf(element)
    if (kind && TARGET_KINDS.has(kind)) targets.set(id, targetOf(element))
  }
  let built: SceneElement[] = []
  try {
    built = buildScene(
      {
        elements: input.add,
        clusters: [],
        direction: "TB",
        embeds: embeds.added,
      },
      { targets, bounds },
      refs,
    ).map((element) => ({ ...element, index: null }))
  } catch (error) {
    if (!(error instanceof SceneInputError)) throw error
    throw new SceneInputError(error.message.replace(/^elements\[/gm, "add["))
  }
  for (const element of built) {
    for (const binding of [element.startBinding, element.endBinding]) {
      const shape = boundIdOf(binding)
      if (!live.has(shape)) continue
      const target = touch(shape)
      target.boundElements = [
        ...boundElementsOf(target),
        { id: element.id, type: "arrow" },
      ]
    }
  }

  for (const raw of input.rawElements ?? []) {
    const rawId = str(raw.id)
    if (rawId && live.has(rawId) && !removed.has(rawId)) {
      const target = touch(rawId)
      const { version, versionNonce, updated } = target
      Object.assign(target, raw, { id: rawId, version, versionNonce, updated })
      lines.push(`Patch raw ${str(raw.type) || "element"} [${rawId}]`)
    } else {
      const id = rawId || newId()
      const now = Date.now()
      const rawEl = {
        angle: 0,
        strokeColor: "#1e1e1e",
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: 2,
        strokeStyle: "solid",
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        boundElements: null,
        link: null,
        locked: false,
        ...raw,
        id,
        seed: num(raw.seed, randomInt(1, 2 ** 31)),
        version: 1,
        versionNonce: randomInt(1, 2 ** 31),
        isDeleted: raw.isDeleted === true,
        updated: now,
        index: null,
      } as SceneElement
      created.push(rawEl)
      lines.push(`Add raw ${str(raw.type) || "element"} [${id}]`)
    }
  }

  const after = new Map(live)
  for (const element of [...next.values(), ...created, ...built])
    after.set(element.id, element)
  const describeAfter = namer(after)
  for (const element of built) {
    if (element.type === "embeddable") lines.push("Add HTML embed")
    else if (!str(element.containerId))
      lines.push(`Add ${describeAfter(element)}`)
  }

  // Tabs place new elements on top; null tells Excalidraw to index them.
  const elements = [...next.values(), ...created, ...built].map((element) =>
    next.has(element.id) ? element : { ...element, index: null },
  )
  return {
    elements,
    base,
    changes: lines,
  }
}

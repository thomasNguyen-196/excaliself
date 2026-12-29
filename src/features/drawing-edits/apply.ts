// How a member's tab applies a proposed edit to its own canvas. From there
// the canvas's usual writer (the Room, or autosave) carries it.

import type { SceneElement } from "@/features/collab/protocol"
import { missingDestination, readLinks } from "@/features/embeds/model"

/**
 * Which edit of an element this is. Both parts: two edits can share a
 * version, and the nonce picks the winner.
 */
export type Revision = { version: number; versionNonce: number }

type Versioned = Revision & { readonly id: string }

/** Recheck changed elements by revision, link destinations by availability. */
export function isStale(
  current: readonly SceneElement[],
  base: Record<string, Revision>,
  edited: readonly SceneElement[] = [],
): boolean {
  const byId = new Map(current.map((element) => [element.id, element]))
  for (const [id, { version, versionNonce }] of Object.entries(base)) {
    const element = byId.get(id)
    if (element?.version !== version || element.versionNonce !== versionNonce)
      return true
  }
  const changes = new Map(edited.map((element) => [element.id, element]))
  return edited.some(
    (element) =>
      !element.isDeleted &&
      missingDestination(
        readLinks(element),
        byId.get(element.id),
        (id) => changes.get(id) ?? byId.get(id),
      ),
  )
}

type LayerHint = "front" | "back" | undefined

function layerOf(element: unknown): LayerHint {
  if (!element || typeof element !== "object") return undefined
  const custom = (element as { customData?: Record<string, unknown> }).customData
  const value = custom?.mcpLayer
  return value === "back" || value === "front" ? value : undefined
}

function stripLayerHint<T extends Versioned>(element: T, clearIndex: boolean): T {
  const obj = element as T & {
    customData?: Record<string, unknown>
    index?: string | null
  }
  if (!obj.customData || !("mcpLayer" in obj.customData)) {
    return clearIndex ? ({ ...obj, index: null } as T) : element
  }
  const { mcpLayer: _drop, ...restCustom } = obj.customData
  const next: Record<string, unknown> = { ...obj }
  if (Object.keys(restCustom).length > 0) next.customData = restCustom
  else delete next.customData
  if (clearIndex) next.index = null
  return next as T
}

/**
 * The scene with the edit in it: changed elements replaced in place, new ones
 * on top, unless customData.mcpLayer requests "back" (prepended) or "front"
 * (appended) with index: null so Excalidraw re-indexes them.
 */
export function withEdit<T extends Versioned>(
  current: readonly T[],
  edited: readonly T[],
): T[] {
  const known = new Set(current.map(({ id }) => id))
  const toBack: T[] = []
  const toFront: T[] = []
  const inPlace = new Map<string, T>()
  const moved = new Set<string>()

  for (const element of edited) {
    const hint = layerOf(element)
    if (hint === "back") {
      toBack.push(stripLayerHint(element, true))
      moved.add(element.id)
    } else if (!known.has(element.id) || hint === "front") {
      toFront.push(stripLayerHint(element, true))
      moved.add(element.id)
    } else {
      inPlace.set(element.id, stripLayerHint(element, false))
    }
  }

  const middle = current
    .filter((element) => !moved.has(element.id))
    .map((element) => inPlace.get(element.id) ?? element)

  return [...toBack, ...middle, ...toFront]
}

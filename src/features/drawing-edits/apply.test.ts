import { expect, test } from "vitest"
import { isStale, withEdit } from "./apply"

const el = (id: string, version: number, versionNonce = 1) => ({
  id,
  version,
  versionNonce,
})

test("stale once a changed element moved on or is gone", () => {
  const scene = [el("a", 3), el("b", 1)]
  const base = (version: number, versionNonce = 1) => ({
    version,
    versionNonce,
  })
  expect(isStale(scene, { a: base(3) })).toBe(false)
  expect(isStale(scene, { a: base(2) })).toBe(true)
  expect(isStale(scene, { c: base(1) })).toBe(true)
  // Another edit at the same version: its nonce tells it apart.
  expect(isStale(scene, { a: base(3, 2) })).toBe(true)
})

test("replaces changed elements in place and puts new ones on top", () => {
  const scene = [el("a", 3), el("b", 1)]
  expect(withEdit(scene, [el("new", 1), el("a", 4)])).toEqual([
    el("a", 4),
    el("b", 1),
    el("new", 1),
  ])
})

test("withEdit honors mcpLayer back/front hints and strips them", () => {
  const current = [
    { id: "a", version: 1, versionNonce: 1, index: "a0" },
    { id: "b", version: 1, versionNonce: 2, index: "a1" },
  ]
  const edited = [
    {
      id: "bg",
      version: 1,
      versionNonce: 3,
      index: null,
      customData: { mcpLayer: "back" },
    },
    {
      id: "a",
      version: 2,
      versionNonce: 4,
      index: null,
      customData: { mcpLayer: "front", keep: true },
    },
  ]
  const merged = withEdit(current, edited)
  expect(merged.map((el) => el.id)).toEqual(["bg", "b", "a"])
  expect((merged[0] as { customData?: unknown }).customData).toBeUndefined()
  expect((merged[2] as { customData?: unknown }).customData).toEqual({
    keep: true,
  })
  expect((merged[2] as { index?: unknown }).index).toBeNull()
})

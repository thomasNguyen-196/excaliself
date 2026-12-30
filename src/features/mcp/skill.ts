// Built-in skill guide returned by the `excaliself-skill` MCP tool so any
// LLM client can master Excaliself's workflow, schema, routing, layering,
// and visual polish without guessing.

export const SKILL_TOPICS = [
  "overview",
  "routing",
  "layers",
  "editing",
  "styling",
  "raw",
  "all",
] as const

export type SkillTopic = (typeof SKILL_TOPICS)[number]

const SECTIONS: Record<Exclude<SkillTopic, "all">, string> = {
  overview: `# Excaliself MCP Skill — Overview & Core Workflow

Excaliself is a self-hosted Excalidraw with Spaces (\`"private"\`, \`"team"\`, shared Spaces), real-time rooms, and a safe **Proposal → Apply** edit flow.

## 1. Golden Workflow (Always Follow)
- **New drawing:** \`preview_drawing\` → inspect PNG + \`issues[]\` → fix & re-preview → \`create_drawing\` once with clean content.
- **Edit existing drawing:** \`read_drawing\` (get \`[id …]\` and coordinates) → \`preview_drawing_edit\` (omit \`summary\`, nothing proposed) → inspect PNG + \`issues[]\` → fix & re-preview → \`edit_drawing\` with one clear \`summary\`.
- **Never** claim an edit is applied until \`edit_drawing\` or \`get_drawing_edit\` reports \`"applied"\`. Always share the drawing link when status is \`"pending"\`.

## 2. Coordinate System & Layout Grid
- Origin \`(0, 0)\`, **\`x\` increases rightward**, **\`y\` increases downward** (canvas pixels).
- Spacing targets: **80–120 px** between tiers, **40–60 px** between siblings (120+ px for labeled arrows), **40–50 px** padding inside zone boxes.
- Shape sizing: \`width >= max(160, chars * 12)\`, \`height >= 60\` (single-line) or \`80+\` (multi-line).

## 3. Essential Capabilities (Do Not Use Fragile Workarounds)
- **Routed / orthogonal arrows:** Use ONE real \`arrow\` with \`from\`, \`to\`, \`elbowed: true\`, and absolute \`points: [[x0,y0], [x1,y1], ...]\`. Never fake a bent arrow with 3 disconnected lines.
- **Background zones / z-order:** Set \`layer: "back"\` and \`locked: true\` on zone rectangles so they sit behind existing elements without covering them. Never put a centered \`label\` on a large zone rectangle — place a free-standing \`text\` at its top-left, or use \`type: "frame"\` with \`name\`.
- **In-place edits:** \`change\` supports full styling & typography (\`strokeColor\`, \`backgroundColor\`, \`strokeStyle\`, \`strokeWidth\`, \`opacity\`, \`roughness\`, \`fillStyle\`, \`roundness\`, \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`), arrow \`points\`/\`elbowed\`/\`startArrowhead\`/\`endArrowhead\`/\`from\`/\`to\`, frame \`name\`, and \`stickynote\`.
- **Advanced escape hatch:** Use \`rawElements\` in \`edit_drawing\` / \`preview_drawing_edit\` to upsert raw Excalidraw JSON (\`freedraw\`, \`fixedSegments\`, custom bindings) through the same Proposal → Apply flow.

## 4. Deep-Dive Topics
Call \`excaliself-skill\` with \`topic\`:
- \`"routing"\` — \`points\`, \`elbowed\`, curved vs orthogonal corridors, outline snapping, rebinding \`from\`/\`to\`.
- \`"layers"\` — \`layer: "back" | "front"\`, \`locked\`, \`groupIds\`, \`frame\` vs zone rectangles.
- \`"editing"\` — full \`add\` / \`change\` / \`remove\` reference, \`stickynote\`, \`embeds\`, \`images\`, \`libraryItems\`, stale handling.
- \`"styling"\` — palettes, \`roughness: 0\` technical look, typography, anti-patterns, pre-Apply quality checklist.
- \`"raw"\` — \`rawElements\` upsert recipes, \`export_scene\`, \`import_scene\`.
- \`"all"\` — return every topic in one call.`,

  routing: `# Excaliself MCP Skill — Arrow Routing & Bindings

## 1. Orthogonal (Elbowed) Arrows Around Obstacles
Use **one real bound arrow** with \`elbowed: true\` and absolute canvas \`points\`:
\`\`\`json
{
  "type": "arrow",
  "from": "tbl_orders",
  "to": "tbl_users",
  "elbowed": true,
  "points": [
    [250, 120],
    [250, 40],
    [680, 40],
    [680, 120]
  ],
  "label": "user_id"
}
\`\`\`
- \`points\` are **absolute canvas coordinates** \`[[x, y], ...]\` (2–50 points), matching \`read_drawing\` positions.
- When \`from\` / \`to\` are provided, endpoints already on or outside each shape's edge stay at their exact coordinates (endpoints strictly inside project straight along the first/last segment to the outline), and \`startBinding.fixedPoint\` / \`endBinding.fixedPoint\` are computed on the matching edge so 90° segments stay straight.
- \`elbowed: true\` automatically sets \`roundness: null\` for crisp 90° corners.
- For **curved arcs** over obstacles, omit \`elbowed\` (default \`false\`) and supply 3+ \`points\` with \`roundness: "round"\`.
- Explicit \`points\` are never simplified away.

## 2. Editing & Preserving Routed Arrows
- Update an existing arrow's route in place: \`change: [{ "id": "arr_1", "elbowed": true, "points": [[...], [...], [...]] }]\`.
- **Rebind without deleting:** \`change: [{ "id": "arr_1", "from": "shape_a", "to": "shape_c" }]\` (pass \`null\` to detach an end). Old and new shapes' \`boundElements\` update automatically.
- **Arrowheads:** \`startArrowhead\` / \`endArrowhead\` accept \`"arrow" | "triangle" | "circle" | "bar" | "diamond" | null\`.
- **Moving shapes:** Moving/resizing a bound shape preserves interior waypoints of multi-point arrows (only the endpoint attached to the moved shape re-snaps to its outline).

## 3. Routing Anti-Patterns
- **Never** fake a bent arrow using 2–3 separate \`line\`/\`arrow\` segments — they break when shapes move and cannot be dragged cleanly.
- **Never** route an arrow straight through an unrelated table/box when a corridor waypoint around it is available.
- Keep arrow labels short (≤ 12 chars) or omit on dense diagrams so midpoint labels don't collide with boxes.`,

  layers: `# Excaliself MCP Skill — Z-Order, Zones, Frames & Grouping

## 1. Z-Order (\`layer: "back" | "front"\`)
- By default, newly added elements sit on top (\`"front"\`).
- When adding a **zone background rectangle** to an existing drawing (or creating one anywhere in \`elements\`), pass:
  \`\`\`json
  {
    "type": "rectangle",
    "id": "zone_1_bg",
    "x": 20, "y": 100, "width": 900, "height": 520,
    "backgroundColor": "#ebfbee",
    "strokeColor": "#2f9e44",
    "strokeStyle": "dashed",
    "opacity": 70,
    "roughness": 0,
    "layer": "back",
    "locked": true
  }
  \`\`\`
- You can also reorder existing elements in \`change\`: \`{ "id": "existing_bg", "layer": "back" }\` or \`{ "id": "callout", "layer": "front" }\`.
- Bound labels automatically travel with their container so text is never buried behind its own box.

## 2. Zone Background Anti-Pattern
- **Never** put \`label\` on a large background zone rectangle — Excalidraw centers bound text dead-center inside the rectangle, right on top of inner elements.
- **Do instead:**
  1. A \`layer: "back"\`, \`locked: true\` rectangle + a separate free-standing \`text\` element at \`(x + 16, y + 12)\`, **OR**
  2. \`type: "frame"\` with \`name: "Zone 1 — Core"\`, which renders its title cleanly above the top-left border.

## 3. Locking & Grouping
- \`locked: true\`: prevents accidental dragging of backgrounds/guides in the editor.
- \`groupIds: ["tbl_users"]\`: share the same group id across a table's header rectangle, body rectangle, and text elements so the user can move the whole table as one unit.`,

  editing: `# Excaliself MCP Skill — Editing Reference (\`add\` / \`change\` / \`remove\`)

## 1. Element Types in \`add\` & \`create_drawing\`
- Shapes: \`"rectangle"\`, \`"ellipse"\`, \`"diamond"\`, \`"stickynote"\` (default fill \`#ffec99\`), \`"frame"\` (uses \`name\` for title).
- Text: \`"text"\` (free-standing; supports \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`strokeColor\`, \`opacity\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`).
- Connectors: \`"arrow"\`, \`"line"\` (\`from\`/\`to\`, \`start\`/\`end\`, \`points\`, \`elbowed\`, \`startArrowhead\`, \`endArrowhead\`, \`strokeWidth\`, \`strokeStyle\`, \`label\`).
- Extras in \`edit_drawing\`: \`embeds\` (clickable HTML screens), \`images\` (data URLs, placed below \`add\`), \`libraryItems\` (Team library copies), \`rawElements\` (raw Excalidraw JSON upsert).

## 2. Full \`change\` Field Matrix
- **shape:** \`label\`, \`x\`, \`y\`, \`width\`, \`height\`, \`strokeColor\`, \`backgroundColor\`, \`strokeStyle\`, \`strokeWidth\`, \`opacity\`, \`roughness\`, \`fillStyle\`, \`roundness\`, \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`.
- **stickynote:** \`label\`, \`x\`, \`y\`, \`width\`, \`height\`, \`strokeColor\`, \`backgroundColor\`, \`opacity\`, \`roughness\`, \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`.
- **frame:** \`name\`, \`x\`, \`y\`, \`width\`, \`height\`, \`locked\`, \`groupIds\`, \`layer\`.
- **text:** \`text\`, \`x\`, \`y\`, \`width\` (enables wrapping), \`strokeColor\`, \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`opacity\`, \`roughness\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`.
- **connector:** \`label\`, \`strokeColor\`, \`strokeStyle\`, \`strokeWidth\`, \`opacity\`, \`roughness\`, \`roundness\`, \`fontSize\`, \`fontFamily\`, \`textAlign\`, \`startArrowhead\`, \`endArrowhead\`, \`from\`, \`to\`, \`points\`, \`elbowed\`, \`locked\`, \`groupIds\`, \`layer\`. (On \`line\`, \`label\`, \`elbowed\`, arrowheads, and \`from\`/\`to\` are rejected.)
- **embed:** \`html\`, \`links\`, \`x\`, \`y\`, \`width\`, \`height\`, \`angle\`, \`locked\`, \`groupIds\`, \`layer\`.

## 3. Stale Proposals & Clean Diffs
- If \`edit_drawing\` returns \`"stale"\`, the user edited the canvas before clicking Apply. Call \`read_drawing\` again and re-propose against the fresh state.
- Pass \`label: ""\` to remove a shape/arrow label; never pass a bound label's id directly to \`remove\` or \`change\`.`,

  styling: `# Excaliself MCP Skill — Visual Polish & Quality Checklist

## 1. Match the Existing Drawing
- Check \`preview_drawing_edit\` warnings (e.g. \`style-mismatch\`) and \`read_drawing\` output.
- For technical diagrams (ERD, architecture, flowcharts), prefer crisp style:
  \`{ "roughness": 0, "fontFamily": "normal", "fillStyle": "solid", "roundness": "round" }\` (or \`"sharp"\` for rigid boxes, \`"code"\` for schema fields).

## 2. Recommended Excalidraw Palette (Fill → Matching Dark Stroke)
- Blue: \`#a5d8ff\` → \`#1971c2\`
- Green: \`#b2f2bb\` → \`#2f9e44\`
- Yellow: \`#ffec99\` → \`#f08c00\`
- Red: \`#ffc9c9\` → \`#e03131\`
- Violet: \`#d0bfff\` → \`#6741d9\`
- Gray / Neutral: \`#e9ecef\` → \`#495057\`

## 3. Pre-Apply Quality Checklist (Inspect the Preview PNG!)
1. **No truncated or overflowing text** — widen shapes or wrap text.
2. **No unintended overlaps** — every shape has ≥ 40 px breathing room; zone backgrounds are \`layer: "back"\` + \`locked: true\`.
3. **No spaghetti arrows** — route around unrelated boxes using \`elbowed: true\` + \`points\`.
4. **Consistent visual style** — uniform \`roughness\`, \`fontFamily\`, \`strokeWidth\`, and color semantics.
5. **Readable typography** — body ≥ 16 px, titles ≥ 20 px; \`read_drawing\` lists up to 500 elements per section with stroke, opacity, lock, group, and elbow/point metadata.`,

  raw: `# Excaliself MCP Skill — Raw Excalidraw Escape Hatch

## 1. \`rawElements\` in \`edit_drawing\` / \`preview_drawing_edit\`
Use \`rawElements\` when you need native Excalidraw fields not exposed in \`add\`/\`change\` (e.g. \`freedraw\`, \`fixedSegments\`, exact \`startBinding.fixedPoint\`, custom \`customData\`, or bulk JSON patching):
\`\`\`json
{
  "id": "<drawing-id>",
  "summary": "Add custom freedraw highlight",
  "rawElements": [
    {
      "type": "freedraw",
      "id": "highlight_1",
      "x": 100, "y": 100,
      "points": [[0, 0], [40, 5], [80, 0]],
      "pressures": [0.5, 0.7, 0.5],
      "strokeColor": "#f08c00",
      "strokeWidth": 4
    }
  ]
}
\`\`\`
- **Upsert behavior:** If \`raw.id\` matches an existing element in the drawing, it patches/replaces it in place (automatically bumping \`version\`/\`versionNonce\` and recording stale-check \`base\`). Otherwise it inserts a new element.
- **Z-order with \`rawElements\`:** Include \`"customData": { "mcpLayer": "back" }\` to send a raw element to the back on Apply.

## 2. Full Scene Export / Import
- \`export_scene\`: downloads the exact \`.excalidraw\` JSON (useful when inspecting exact coordinates, \`fixedSegments\`, or bindings beyond \`read_drawing\`'s summary).
- \`import_scene\`: creates a **brand-new** drawing from a complete \`.excalidraw\` JSON payload (up to 50,000 elements).`,
}

export function getSkillGuide(topic: SkillTopic = "overview"): string {
  if (topic === "all") {
    return (
      ["overview", "routing", "layers", "editing", "styling", "raw"] as const
    )
      .map((key) => SECTIONS[key])
      .join("\n\n---\n\n")
  }
  return SECTIONS[topic]
}

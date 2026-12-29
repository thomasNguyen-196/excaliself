import { expect, test } from "vitest"
import { getSkillGuide, SKILL_TOPICS } from "./skill"

test("excaliself-skill returns non-empty guides for every topic and full playbook for all", () => {
  for (const topic of SKILL_TOPICS) {
    const content = getSkillGuide(topic)
    expect(content.length).toBeGreaterThan(200)
  }
  const all = getSkillGuide("all")
  expect(all).toContain("elbowed")
  expect(all).toContain('layer: "back"')
  expect(all).toContain("rawElements")
  expect(all).toContain("preview_drawing_edit")
})

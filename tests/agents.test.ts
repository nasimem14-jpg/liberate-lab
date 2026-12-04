import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENTS, CATEGORIES } from "../lib/agents";
import { buildAgentInstructions } from "../lib/audit/agent";

test("100 agentes, 10 categorías, 10 por categoría", () => {
  assert.equal(AGENTS.length, 100);
  assert.equal(CATEGORIES.length, 10);
  assert.deepEqual(AGENTS.map(a => a.id), Array.from({ length: 100 }, (_, i) => i + 1));
  for (const category of CATEGORIES) assert.equal(AGENTS.filter(a => a.category === category).length, 10, category);
});

test("cada agente tiene textos propios y criterios", () => {
  for (const key of ["name", "role", "perspective", "instructions"] as const) {
    assert.equal(new Set(AGENTS.map(a => a[key].toLowerCase())).size, 100, key);
  }
  assert.equal(new Set(AGENTS.map(a => a.criteria.join("|"))).size, 100);
  for (const a of AGENTS) {
    assert.ok(a.criteria.length >= 2);
    const prompt = buildAgentInstructions(a);
    for (const part of [a.role, a.perspective, a.instructions, ...a.criteria]) assert.ok(prompt.includes(part));
  }
});

test("ningún par de agentes tiene definiciones casi idénticas", () => {
  const words = AGENTS.map(a => new Set(`${a.role} ${a.perspective} ${a.instructions} ${a.criteria.join(" ")}`.toLowerCase().match(/\p{L}{4,}/gu)));
  for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) {
    const shared = [...words[i]].filter(w => words[j].has(w)).length;
    assert.ok(shared / (words[i].size + words[j].size - shared) < 0.35, `${AGENTS[i].name} / ${AGENTS[j].name}`);
  }
});

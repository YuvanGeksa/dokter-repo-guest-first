import test from "node:test";
import assert from "node:assert/strict";
import { resolveGlass } from "../lib/glass-preferences";

test("glass: URL beats saved, saved beats detection", () => {
  assert.equal(resolveGlass("low", "high", null, "balanced").tier, "low");
  assert.equal(resolveGlass("auto", "low", null, "high").tier, "high");
  assert.equal(resolveGlass(null, "high", null, "low").tier, "high");
  assert.equal(resolveGlass("bogus", null, null, "low").tier, "low");
});

test("glass: intensity is independent, with a default per tier", () => {
  assert.equal(resolveGlass(null, "high", null, "low").intensity, 70);
  assert.equal(resolveGlass(null, "high", "0", "low").intensity, 0);
  assert.equal(resolveGlass(null, null, "999", "balanced").intensity, 50);
});

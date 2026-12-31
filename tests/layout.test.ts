import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("app shell uses a bounded flex layout with stable scrollbar geometry", () => {
  const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
  assert.match(css, /scrollbar-gutter:\s*stable/);
  assert.match(css, /\.app-frame\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.desktop-sidebar\s*\{[^}]*flex:\s*0 0 248px/s);
  assert.match(css, /html\[data-rail\] \.desktop-sidebar\s*\{[^}]*flex-basis:\s*72px/s);
  assert.match(css, /\.app-main\s*\{[^}]*flex:\s*1 1 0%/s);
  assert.match(css, /container-name:\s*app-main/);
  assert.match(css, /@container app-main/);
});

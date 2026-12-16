// The PR screen's key routing (prkeys.js): run with `node --test app/mods/github/test/*.test.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tabFor, prRoute } from "../prkeys.js";

test("tab and shift-tab step through the tabs; nothing else picks one", () => {
  assert.equal(tabFor("tab", "files"), "overview");
  assert.equal(tabFor("shift-tab", "overview"), "files");
  for (const k of ["1", "2", "3", "left", "right", "x"]) assert.equal(tabFor(k, "files"), null, k);
});

test("no letter or digit does anything on any tab: what they did is a button now", () => {
  for (const tab of ["overview", "checks", "files"]) {
    for (const k of ["m", "d", "w", "s", "a", "l", "o", "y", "r", "c", "x", "h", "j", "k", "1", "2", "3", "left", "backspace"]) {
      assert.equal(prRoute(k, tab, false), null, `${k} on ${tab}`);
    }
  }
});

test("cmd-r reloads from every tab, once per press", () => {
  for (const tab of ["overview", "checks", "files"]) assert.equal(prRoute("cmd-r", tab, false), "reload", tab);
  assert.equal(prRoute("cmd-r", "files", false, true), "ignore", "held");
});

test("Checks has ↑ ↓ and enter; a held ↓ still moves, a held enter opens nothing more", () => {
  for (const k of ["up", "down", "enter"]) assert.equal(prRoute(k, "checks", false), "checks", k);
  assert.equal(prRoute("down", "checks", false, true), "checks");
  assert.equal(prRoute("enter", "checks", false, true), "ignore");
  assert.equal(prRoute("down", "overview", false), null);
});

test("a menu open on Overview has the keys, but tab still switches tabs", () => {
  assert.equal(prRoute("down", "overview", true), "menu");
  assert.equal(prRoute("enter", "overview", true), "menu");
  assert.equal(prRoute("tab", "overview", true), "tab");
});

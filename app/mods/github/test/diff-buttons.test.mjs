// The buttons drawn inside the diff's list, and which one a press landed on
// (diffbuttons.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buttonsOf, buttonAt, pressedButton, pressOf, GUTTER } from "../diffbuttons.js";
import { diffItems, ACTIONS_H } from "../diffitems.js";

const W = 600;
const comment = (id, extra = {}) => ({ id, author: "sam", body: "hi", created: 0, state: "pending", mine: true, canEdit: true, canDelete: true, ...extra });
const thread = (extra = {}) => ({
  id: "T1", path: "a.go", subject: "line", line: 2, side: "right", startLine: 0, hunk: "",
  resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: false, comments: [comment("C1")], ...extra,
});
const row = (kind = "add") => ({ kind: "row", key: "r1", h: 20, row: { kind, old: 0, new: 2, text: "x" } });
const first = (c, t = thread()) => ({ kind: "comment", key: `c:${c.id}:0`, h: 60, first: true, c, t });
const ids = (it) => buttonsOf(it).map((b) => b.id);
const left = (b, width = W) => b.x ?? width - b.r - b.w;
const mid = (b, width = W) => [left(b, width) + b.w / 2, b.y + b.h / 2];

test("a line of the diff has a +, in the gutter kept clear for it; a hunk's header and a note have none", () => {
  for (const kind of ["add", "del", "ctx"]) assert.deepEqual(ids(row(kind)), ["comment"], kind);
  assert.deepEqual(ids(row("hunk")), []);
  assert.deepEqual(ids(row("note")), []);
  const [plus] = buttonsOf(row());
  assert.ok(plus.x >= 3 && plus.x + plus.w <= 3 + GUTTER, "inside the gutter, past the cursor's bar");
  assert.equal(buttonAt(row(), 12, 10, W), "comment");
  assert.equal(buttonAt(row(), 12, 1, W), "comment", "anywhere in the row's height");
  assert.equal(buttonAt(row(), 60, 10, W), null, "the line itself only moves the cursor");
});

test("a comment of yours has Edit and Delete at its first line's end, as GitHub lets you; anyone else's has none", () => {
  assert.deepEqual(ids(first(comment("C1"))), ["edit", "delete"]);
  assert.deepEqual(ids(first(comment("C1", { state: "submitted" }))), ["edit", "delete"], "a published one too");
  assert.deepEqual(ids(first(comment("C1", { canEdit: false }))), ["delete"]);
  assert.deepEqual(ids(first(comment("C1", { canEdit: false, canDelete: false }))), []);
  assert.deepEqual(ids(first(comment("C1", { mine: false, author: "jonas" }))), [], "an admin may edit anyone's on GitHub; here only your own have the buttons");
  assert.deepEqual(ids({ ...first(comment("C1")), first: false }), [], "only on its first piece");
  assert.deepEqual(ids(first(comment("C1"), thread({ local: true }))), [], "not while its thread is being read back");
});

test("Delete is rightmost and Edit left of it; one that isn't shown leaves no gap", () => {
  const [edit, del] = buttonsOf(first(comment("C1")));
  assert.equal(left(del) + del.w, W - 25);
  assert.equal(left(edit) + edit.w + 8, left(del));
  const [only] = buttonsOf(first(comment("C1", { canDelete: false })));
  assert.equal(only.id, "edit");
  assert.equal(left(only) + only.w, W - 25);
});

test("a press on a button is that button; beside, above or below it, nothing", () => {
  const it = first(comment("C1"));
  const [edit, del] = buttonsOf(it);
  assert.equal(buttonAt(it, ...mid(edit), W), "edit");
  assert.equal(buttonAt(it, ...mid(del), W), "delete");
  assert.equal(buttonAt(it, left(edit) - 20, edit.y + 5, W), null, "left of both");
  assert.equal(buttonAt(it, left(edit) + edit.w + 4, edit.y + 5, W), null, "between them");
  assert.equal(buttonAt(it, mid(del)[0], del.y + del.h + 10, W), null, "in the comment's text");
  assert.equal(buttonAt(it, mid(del)[0], del.y - 5, W), null);
});

test("the boxes follow the item's width: a wider list moves the right-hand buttons, not the left-hand ones", () => {
  const it = first(comment("C1"));
  const [, del] = buttonsOf(it);
  assert.equal(buttonAt(it, ...mid(del, 900), 900), "delete");
  assert.equal(buttonAt(it, ...mid(del, 600), 900), null, "where it was at 600 wide");
  assert.equal(buttonAt(row(), 12, 10, 900), "comment");
});

test("a thread's first line has Hide, or Show when it's folded", () => {
  const head = (folded) => ({ kind: "thread", key: "t:T1", h: 30, t: thread(), folded });
  assert.deepEqual(buttonsOf(head(false)).map((b) => [b.id, b.label]), [["fold", "Hide"]]);
  assert.deepEqual(buttonsOf(head(true)).map((b) => [b.id, b.label]), [["fold", "Show"]]);
  assert.equal(buttonAt(head(true), ...mid(buttonsOf(head(true))[0]), W), "fold");
});

test("a thread ends in Reply and Resolve conversation, each only if GitHub offers it", () => {
  const acts = (t) => ({ kind: "actions", key: "a:T1", h: ACTIONS_H, t });
  assert.deepEqual(buttonsOf(acts(thread())).map((b) => b.label), ["Reply", "Resolve conversation"]);
  assert.deepEqual(buttonsOf(acts(thread({ resolved: true, canResolve: false, canUnresolve: true }))).map((b) => b.label), ["Reply", "Unresolve conversation"]);
  assert.deepEqual(buttonsOf(acts(thread({ canResolve: false }))).map((b) => b.label), ["Reply"]);
  const [only] = buttonsOf(acts(thread({ canReply: false })));
  assert.equal(only.id, "resolve");
  assert.equal(only.x, buttonsOf(acts(thread()))[0].x, "no gap where Reply would be");
  const [reply, resolve] = buttonsOf(acts(thread()));
  assert.equal(buttonAt(acts(thread()), ...mid(reply), W), "reply");
  assert.equal(buttonAt(acts(thread()), ...mid(resolve), W), "resolve");
  assert.ok(reply.y + reply.h <= ACTIONS_H);
});

test("the list's items end a thread in its buttons' line, unless it's folded or has none to offer", () => {
  const rows = [{ kind: "ctx", old: 1, new: 1, text: "a" }, { kind: "add", old: 0, new: 2, text: "b" }];
  const kinds = (t, folded = false) => diffItems({ rows, threads: [t], folded: () => folded, width: W }).map((it) => it.kind);
  assert.deepEqual(kinds(thread()), ["row", "row", "thread", "comment", "actions"]);
  assert.deepEqual(kinds(thread(), true), ["row", "row", "thread"]);
  assert.deepEqual(kinds(thread({ canReply: false, canResolve: false })), ["row", "row", "thread", "comment"]);
  assert.deepEqual(kinds(thread({ local: true })), ["row", "row", "thread", "comment"]);
  const items = diffItems({ rows, threads: [thread()], folded: () => false, width: W });
  assert.deepEqual(items.filter((it) => it.last).map((it) => it.kind), ["actions"], "only the last piece closes the card");
});

test("a click's item and where the press landed in the list give the button, scrolled or not", () => {
  const items = [row(), row(), { kind: "thread", key: "t:T1", h: 30, t: thread(), folded: false }, first(comment("C1"))];
  const [, del] = buttonsOf(items[3]);
  const [x, y] = mid(del);
  const top = 20 + 20 + 30;
  assert.equal(pressedButton(items, 3, { x, y: top + y, width: W }, 0), "delete");
  assert.equal(pressedButton(items, 3, { x, y: top + y - 35, width: W }, 35), "delete", "scrolled 35 down");
  assert.equal(pressedButton(items, 3, { x, y: top + y, width: W }, 35), null, "the same spot is the comment's text once scrolled");
  assert.equal(pressedButton(items, 1, { x: 12, y: 30, width: W }, 0), "comment");
  assert.equal(pressedButton(items, 3, null, 0), null, "no press to go by");
  assert.equal(pressedButton(items, 9, { x, y, width: W }, 0), null);
  assert.equal(pressedButton(items, 3, { x, y: NaN, width: W }, 0), null);
});

test("a press is read from the event in the list's own box, in the px a script writes", () => {
  assert.deepEqual(pressOf({ local_position: { x: 10, y: 20 }, bounds: { x: 300, y: 100, width: 640, height: 400 } }, 600), { x: 10, y: 20, width: 640 });
  assert.deepEqual(pressOf({ position: { x: 310, y: 120 }, bounds: { x: 300, y: 100, width: 640, height: 400 } }, 600), { x: 10, y: 20, width: 640 });
  assert.deepEqual(pressOf({ local_position: { x: 10, y: 20 } }, 600), { x: 10, y: 20, width: 600 }, "no bounds: the width the view last knew");
  assert.equal(pressOf({ position: { x: 310, y: 120 } }, 600), null, "nothing to place it by");
  assert.deepEqual(pressOf({ local_position: { x: 15, y: 30 }, bounds: { x: 0, y: 0, width: 900, height: 400 } }, 600, 1.5), { x: 10, y: 20, width: 600 }, "zoomed: the event is in window px");
  assert.deepEqual(pressOf({ local_position: { x: 10, y: 20 } }, 600, NaN), { x: 10, y: 20, width: 600 }, "no zoom known: as written");
});

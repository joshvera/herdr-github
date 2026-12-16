// What a key does on the Files tab, and what its buttons do (reviewkeys.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { route, reviewAction, commentAction, commentable, deletePrompt, mayMoveKeyboard, MOVES, LINE_KEYS, THREAD_KEYS, FILE_KEYS, OLD_BINARY, NEW_COMMITS, OLDER_COMMIT } from "../reviewkeys.js";

const view = { keyboard: "view" };
const comment = (id, extra = {}) => ({ id, author: "sam", body: "hi", state: "submitted", mine: false, canEdit: false, canDelete: false, ...extra });
const thread = (extra = {}) => ({ id: "T1", resolved: false, canResolve: true, canUnresolve: false, canReply: true, comments: [comment("C1")], ...extra });
const onThread = (t) => ({ state: "ok", follows: true, item: { kind: "thread", key: `t:${t.id}`, t } });
const onRow = (kind = "add") => ({ state: "ok", follows: true, item: { kind: "row", key: "r3", row: { kind, old: 0, new: 4, text: "x := 1" } } });

test("the moves are arrows: a line, with alt a thread, with cmd a file", () => {
  assert.deepEqual(LINE_KEYS, { up: -1, down: 1 });
  assert.deepEqual(THREAD_KEYS, { "alt-up": -1, "alt-down": 1 });
  assert.deepEqual(FILE_KEYS, { "cmd-up": -1, "cmd-down": 1 });
  assert.deepEqual([...MOVES].sort(), ["alt-down", "alt-up", "cmd-down", "cmd-up", "down", "up"]);
});

test("every key at the view goes to the view: no letter is a review key", () => {
  for (const k of ["down", "alt-down", "cmd-up", "enter", "x", "c", "e", "shift-d", "shift-s", "j", "n", "]", "u", "v", "/"]) {
    assert.equal(route(view, k, false), "view", k);
  }
});

test("a held key never acts unless it's a move", () => {
  for (const k of MOVES) assert.equal(route(view, k, true), "view", k);
  for (const k of ["enter", "cmd-enter", "x"]) assert.equal(route(view, k, true), "swallow", k);
});

test("while the filter has the keyboard, a key is typed", () => {
  assert.equal(route({ keyboard: "filter" }, "x", false), "type");
  assert.equal(route({ keyboard: "filter" }, "down", false), "type");
});

test("Resolve conversation resolves an unresolved thread and unresolves a resolved one", () => {
  const t = thread();
  assert.deepEqual(reviewAction("resolve", onThread(t)), { act: "resolve", thread: t, to: true });
  const r = thread({ resolved: true, canResolve: false, canUnresolve: true });
  assert.deepEqual(reviewAction("resolve", onThread(r)), { act: "resolve", thread: r, to: false });
});

test("Resolve conversation says why when it can't act", () => {
  assert.match(reviewAction("resolve", onRow()).say, /no thread there/);
  assert.match(reviewAction("resolve", onThread(thread({ canResolve: false }))).say, /can't resolve/);
  assert.match(reviewAction("resolve", onThread(thread({ canResolve: false, comments: [comment("C1", { state: "pending" })] }))).say, /until your review is sent/);
  assert.match(reviewAction("resolve", onThread(thread({ resolved: true, canUnresolve: false }))).say, /can't unresolve/);
  assert.match(reviewAction("resolve", onThread(thread({ local: true }))).say, /still being read back/);
});

test("an old herdr-github is named, and loading isn't mistaken for one", () => {
  assert.equal(reviewAction("resolve", { state: "old", follows: false, item: null }).say, OLD_BINARY);
  assert.equal(reviewAction("resolve", { ...onThread(thread()), follows: false }).say, OLD_BINARY);
  assert.match(reviewAction("resolve", { state: "loading", follows: false, item: null }).say, /Still loading/);
});

const composing = { keyboard: "composer", composer: true };

test("A5: with the composer focused, a key only types; cmd-enter sends", () => {
  for (const k of ["x", "c", "e", "1", "y", "j", "enter", "down", "alt-down"]) assert.equal(route(composing, k, false), "type", k);
  assert.equal(route(composing, "tab", false), "swallow", "github.tab does nothing");
  assert.equal(route(composing, "shift-tab", false), "swallow");
  assert.equal(route(composing, "cmd-enter", false), "send");
});

test("with the composer open but not focused, cmd-enter sends and the arrows still move", () => {
  const open = { keyboard: "view", composer: true };
  assert.equal(route(open, "cmd-enter", false), "send");
  assert.equal(route(open, "cmd-enter", true), "swallow", "never held");
  assert.equal(route(open, "down", false), "view");
});

test("a Delete clicked once is confirmed only by its second click: every key keeps the comment", () => {
  const confirm = { keyboard: "view", confirm: true };
  for (const k of ["y", "enter", "cmd-enter", "down"]) assert.equal(route(confirm, k, false), "confirm", k);
  assert.equal(route(confirm, "y", true), "swallow");
  assert.match(deletePrompt({ state: "pending" }), /^Delete your pending comment\? Click Delete\? again/);
  assert.match(deletePrompt({ state: "submitted" }), /Others will see it gone/);
  assert.doesNotMatch(deletePrompt({ state: "pending" }), /press|\by\b/);
});

test("Send again? takes the next key", () => {
  assert.equal(route({ keyboard: "view", composer: true, again: true }, "cmd-enter", false), "again");
  assert.equal(route({ keyboard: "view", composer: true, again: true }, "cmd-enter", true), "swallow");
});

const mine = (id, extra = {}) => comment(id, { mine: true, canEdit: true, canDelete: true, ...extra });

test("a line's + comments on it; on a hunk header or a note it says why", () => {
  for (const kind of ["add", "del", "ctx"]) {
    assert.equal(commentable({ kind }), true, kind);
    assert.equal(reviewAction("comment", onRow(kind)).act, "comment", kind);
  }
  assert.equal(commentable({ kind: "hunk" }), false);
  assert.match(reviewAction("comment", onRow("hunk")).say, /hunk/);
  assert.match(reviewAction("comment", onRow("note")).say, /a line/);
  assert.match(reviewAction("comment", onThread(thread())).say, /a line of the diff/);
  assert.match(reviewAction("comment", { state: "ok", follows: true, item: null, diff: "binary" }).say, /no diff lines/);
});

test("+ refuses a stale head and a pending review on an older commit", () => {
  assert.equal(reviewAction("comment", { ...onRow(), behind: true }).say, NEW_COMMITS);
  assert.equal(reviewAction("comment", { ...onRow(), head: "h2", review: { commit: "h1" } }).say, OLDER_COMMIT);
  assert.equal(reviewAction("comment", { ...onRow(), head: "h2", review: { commit: "h2" } }).act, "comment");
  assert.doesNotMatch(NEW_COMMITS, /\br\b/, "no key is named");
});

test("Reply replies in its thread, if you may", () => {
  const t = thread();
  assert.deepEqual(reviewAction("reply", onThread(t)), { act: "reply", thread: t });
  assert.match(reviewAction("reply", onThread(thread({ canReply: false }))).say, /can't reply/);
  assert.match(reviewAction("reply", onRow()).say, /no thread there/);
});

const clicked = (t, c, extra = {}) => ({ state: "ok", follows: true, thread: t, comment: c, ...extra });

test("a comment's Edit and Delete act on that comment, not the thread's latest", () => {
  const t = thread({ comments: [mine("C1", { state: "pending" }), comment("C2"), mine("C3", { state: "pending" })] });
  assert.deepEqual(commentAction("edit", clicked(t, t.comments[0])), { act: "edit", thread: t, comment: t.comments[0] });
  assert.deepEqual(commentAction("delete", clicked(t, t.comments[0])), { act: "delete", thread: t, comment: t.comments[0] });
  assert.match(commentAction("edit", clicked(t, mine("C4", { canEdit: false }))).say, /doesn't let you edit/);
  assert.match(commentAction("delete", clicked(t, mine("C4", { canDelete: false }))).say, /doesn't let you delete/);
});

test("Edit on a pending comment waits for a reload after new commits; a published one doesn't", () => {
  const pending = thread({ comments: [mine("C1", { state: "pending" })] });
  assert.equal(commentAction("edit", clicked(pending, pending.comments[0], { behind: true })).say, NEW_COMMITS);
  assert.equal(commentAction("delete", clicked(pending, pending.comments[0], { behind: true })).act, "delete");
  const published = thread({ comments: [mine("C1")] });
  assert.equal(commentAction("edit", clicked(published, published.comments[0], { behind: true })).act, "edit");
});

test("every button on an old herdr-github, or before the files are read, says so", () => {
  for (const verb of ["comment", "reply", "resolve", "submit"]) assert.equal(reviewAction(verb, { ...onRow(), follows: false }).say, OLD_BINARY, verb);
  const t = thread({ comments: [mine("C1")] });
  assert.equal(commentAction("edit", clicked(t, t.comments[0], { follows: false })).say, OLD_BINARY);
  assert.match(commentAction("delete", clicked(t, t.comments[0], { state: "loading" })).say, /Still loading/);
  assert.match(commentAction("edit", clicked(thread({ local: true }), mine("C1"))).say, /still being read back/);
});

test("Review changes opens the submit dialog from anywhere on the tab, once the files are read", () => {
  assert.deepEqual(reviewAction("submit", onRow()), { act: "submit" });
  assert.deepEqual(reviewAction("submit", { state: "ok", follows: true, item: null }), { act: "submit" });
  assert.equal(reviewAction("submit", { state: "ok", follows: false, item: null }).say, OLD_BINARY);
  assert.match(reviewAction("submit", { state: "loading", follows: false, item: null }).say, /Still loading/);
});

test("an outcome that comes by itself moves the keyboard only from the view or the composer (rule 5)", () => {
  const h = (keyboard, extra = {}) => ({ keyboard, dialog: false, composer: true, confirm: false, again: false, ...extra });
  assert.equal(mayMoveKeyboard(h("view")), true);
  assert.equal(mayMoveKeyboard(h("composer")), true);
  assert.equal(mayMoveKeyboard(h("filter")), false, "typing in the filter meanwhile: the next key would land elsewhere");
  assert.equal(mayMoveKeyboard(h("body", { dialog: true })), false, "the dialog's body box");
  assert.equal(mayMoveKeyboard(h("view", { dialog: true })), false, "the dialog's choices");
  assert.equal(mayMoveKeyboard(h("view", { confirm: true })), false, "a Delete waiting for its second click");
});

// What a key does on the Files tab, and what its buttons do. No imports, so
// node can run its rules.
//
// The keys are few on purpose, and none is a letter: everything that changes
// the PR is a button, drawn where it acts (the line's +, a comment's Edit
// and Delete, a thread's Reply and Resolve, Review changes at the top).
//
//   ↑ ↓            a line          alt-↑ alt-↓    a comment thread
//   cmd-↑ cmd-↓    a file          enter          comment on the line, or
//                                                 fold the thread, under the cursor
//   esc            out of what's open             cmd-enter   send what's typed
//
//   key ──► the submit dialog open? ────────► the dialog's; in its text box
//           │                                only tab and cmd-enter
//           a text box has the keyboard? ──► the filter's, or the
//           │                                composer's (cmd-enter sends,
//           │                                tab does nothing, the rest types)
//           held, and not a move? ──────────► nothing
//           a delete to confirm? ───────────► kept: only a second click deletes
//           "Send again?" asked? ───────────► cmd-enter sends, anything else keeps
//           cmd-enter, the composer open ───► send
//           anything else ──────────────────► the view's moves
//
// Typing comes first (spec A5): a key typed in the composer is typed, never
// an action; a held key never sends or confirms.

// The moves, and the keys a held key repeats. Anything else held does
// nothing: a repeat comes faster than anyone sees what it did.
export const LINE_KEYS = { up: -1, down: 1 };
export const THREAD_KEYS = { "alt-up": -1, "alt-down": 1 };
export const FILE_KEYS = { "cmd-up": -1, "cmd-down": 1 };
export const MOVES = new Set([...Object.keys(LINE_KEYS), ...Object.keys(THREAD_KEYS), ...Object.keys(FILE_KEYS)]);

const TABS = new Set(["tab", "shift-tab"]);

export const OLD_BINARY = "This needs a newer herdr-github.";
export const NEW_COMMITS = "New commits pushed. Reload to see them.";
export const OLDER_COMMIT = "Your pending review was started on an older commit. Submit or discard it to comment on the new one.";

/**
 * @typedef {{ keyboard: "view" | "filter" | "composer" | "body", dialog?: boolean, composer?: boolean, confirm?: boolean, again?: boolean }} Holder
 *   keyboard: who has it ("body": the submit dialog's text box); dialog:
 *   the submit dialog is open; composer: one is open (focused or not);
 *   confirm: a delete waits for its second click; again: "Send again?" is asked.
 */

/**
 * Where a key goes.
 * @param {Holder} h
 * @param {string} k
 * @param {boolean} held a repeat
 * @returns {"dialog" | "type" | "send" | "swallow" | "confirm" | "again" | "view"}
 */
export function route(h, k, held) {
  if (h.dialog) {
    if (h.keyboard !== "body") return "dialog";
    return k === "cmd-enter" ? "send" : TABS.has(k) ? "dialog" : "type";
  }
  if (h.keyboard === "composer") return k === "cmd-enter" ? "send" : TABS.has(k) ? "swallow" : "type";
  if (h.keyboard !== "view") return "type";
  if (held && !MOVES.has(k)) return "swallow";
  if (h.confirm) return "confirm";
  if (h.again) return "again";
  if (h.composer && k === "cmd-enter") return "send";
  return "view";
}

/**
 * @typedef {{ act: "resolve", thread: any, to: boolean }
 *   | { act: "comment", row: any }
 *   | { act: "reply", thread: any }
 *   | { act: "edit", thread: any, comment: any }
 *   | { act: "delete", thread: any, comment: any }
 *   | { act: "submit" }
 *   | { say: string }} Action
 */

// Why nothing on the tab can act yet, if so.
function notReady(c) {
  if (c.state === "old") return OLD_BINARY;
  if (c.state !== "ok") return "Still loading the PR's files.";
  if (!c.follows) return OLD_BINARY;
  return "";
}

/**
 * What a button of the review does, or why it can't. `verb`:
 *   "submit"   Review changes: the submit dialog
 *   "comment"  the + on a line (`c.item`: its row), or enter there
 *   "reply"    a thread's Reply (`c.item`: one of the thread's items)
 *   "resolve"  a thread's Resolve or Unresolve conversation
 * @param {"submit" | "comment" | "reply" | "resolve"} verb
 * @param {{ state: string, follows: boolean, item: any, behind?: boolean, head?: string,
 *   review?: { commit: string } | null, diff?: string }} c
 *   state: the view's (ok, loading, old, error); follows: the binary can
 *   take review actions; item: the list item acted on (diffitems.js), if
 *   any; behind: GitHub has a newer head than the one shown; diff: the open
 *   file's diff state.
 * @returns {Action}
 */
export function reviewAction(verb, c) {
  const wait = notReady(c);
  if (wait) return { say: wait };
  if (verb === "submit") return { act: "submit" };
  const it = c.item ?? null;
  const t = it?.t ?? null;
  if (t?.local) return { say: "That comment's thread is still being read back from GitHub." };
  if (verb === "resolve") {
    if (!t) return { say: "There's no thread there to resolve." };
    if (t.resolved && !t.canUnresolve) return { say: "You can't unresolve this thread." };
    if (!t.resolved && !t.canResolve) {
      const pendingOnly = t.comments.length > 0 && t.comments.every((x) => x.state === "pending");
      return { say: pendingOnly ? "A thread with only pending comments can't be resolved until your review is sent." : "You can't resolve this thread." };
    }
    return { act: "resolve", thread: t, to: !t.resolved };
  }
  if (verb === "reply") {
    if (!t) return { say: "There's no thread there to reply in." };
    return t.canReply ? { act: "reply", thread: t } : { say: "You can't reply in this thread." };
  }
  if (verb === "comment") {
    if (it?.kind !== "row") return { say: c.diff && c.diff !== "ok" ? "This file has no diff lines to comment on." : "Comments go on a line of the diff." };
    if (!commentable(it.row)) return { say: it.row.kind === "hunk" ? "Comments go on a line, not on a hunk's header." : "Comments go on a line of the diff." };
    if (c.behind) return { say: NEW_COMMITS };
    if (c.review && c.review.commit && c.review.commit !== c.head) return { say: OLDER_COMMIT };
    return { act: "comment", row: it.row };
  }
  return { say: "" };
}

/**
 * Whether a diff row is a line a comment can go on (not a hunk's header or
 * a note).
 * @param {{ kind: string } | null | undefined} row
 */
export function commentable(row) {
  return row?.kind === "add" || row?.kind === "del" || row?.kind === "ctx";
}

// Editing or deleting one comment of the viewer's, or why not.
function own(verb, t, m, behind) {
  if (!(verb === "edit" ? m.canEdit : m.canDelete)) return { say: `GitHub doesn't let you ${verb} that comment.` };
  if (verb === "edit" && m.state === "pending" && behind) return { say: NEW_COMMITS };
  return { act: verb, thread: t, comment: m };
}

/**
 * What a comment's own Edit or Delete does (hits.js), or why it can't.
 * @param {"edit" | "delete"} verb
 * @param {{ state: string, follows: boolean, thread: any, comment: any, behind?: boolean }} c
 * @returns {Action}
 */
export function commentAction(verb, c) {
  const wait = notReady(c);
  if (wait) return { say: wait };
  if (c.thread?.local) return { say: "That comment's thread is still being read back from GitHub." };
  return own(verb, c.thread, c.comment, c.behind);
}

/**
 * What's said when a comment's Delete is clicked: it waits for a second
 * click on the button, which reads "Delete?" by then.
 * @param {{ state: string }} comment
 */
export function deletePrompt(comment) {
  return comment.state === "pending"
    ? "Delete your pending comment? Click Delete? again to delete it. Anything else keeps it."
    : "Delete your published comment? Others will see it gone. Click Delete? again to delete it. Anything else keeps it.";
}

/**
 * Whether an outcome that came by itself (a send's answer, a poll) may move
 * the keyboard: only from the tab's own keys or the composer. Typing in the
 * filter, the dialog, or a delete waiting to be confirmed keep it (rule 5);
 * the outcome then changes only what's shown.
 * @param {{ keyboard: string, dialog: boolean, confirm: boolean }} h holder(), when the outcome came
 */
export function mayMoveKeyboard(h) {
  return !h.dialog && !h.confirm && (h.keyboard === "view" || h.keyboard === "composer");
}

// What a change sent from the Files tab does to the threads shown, before a
// poll reads it back. No imports, so node can run its rules.
//
// Every function here returns new threads and leaves the old ones alone: the
// view's items are rebuilt when its data changes identity (files.js), and an
// edit in place would draw nothing new.
//
//   x ─────────► withResolved   (at once; put back if GitHub says no)
//   c (ok) ─────► withComment    (the answer's thread, or one made up from
//                                 its comment when GitHub sent none: A7)
//   c reply (ok)► withReply
//   e (ok) ─────► withEdit
//   shift-d (ok)► withoutComment
//   discard (ok)► withoutPending

const swap = (threads, id, fn) => threads.map((t) => (t.id === id ? fn(t) : t));

/**
 * The thread `id` resolved or not, and what the viewer may do to it next.
 * @param {any[]} threads
 * @param {string} id
 * @param {boolean} resolved
 */
export function withResolved(threads, id, resolved) {
  return swap(threads, id, (t) => ({ ...t, resolved, canResolve: !resolved, canUnresolve: resolved }));
}

/**
 * A new thread from a `comment` answer. GitHub answers no thread when the
 * comment started the pending review (A7): then a stand-in holds the
 * comment where it was asked for, under the comment's own id, so the poll
 * that brings the real thread (which has that comment) lets it go.
 * @param {any[]} threads
 * @param {{ thread?: any, comment: any }} answer
 * @param {{ path: string, side: string, line: number }} at
 */
export function withComment(threads, answer, at) {
  const t = answer.thread ?? {
    id: answer.comment.id, path: at.path, subject: "line", line: at.line, side: at.side,
    startLine: 0, startSide: "", originalLine: at.line, hunk: "", resolved: false, outdated: false,
    comments: [answer.comment], canReply: false, canResolve: false, canUnresolve: false, local: true,
  };
  return [...threads.filter((x) => x.id !== t.id), t];
}

/** A reply added to its thread (once, however often it's merged). */
export function withReply(threads, threadId, comment) {
  return swap(threads, threadId, (t) => (t.comments.some((c) => c.id === comment.id) ? t : { ...t, comments: [...t.comments, comment] }));
}

/** A comment's new body, from an `edit` answer. */
export function withEdit(threads, comment) {
  return threads.map((t) => (t.comments.some((c) => c.id === comment.id)
    ? { ...t, comments: t.comments.map((c) => (c.id === comment.id ? { ...c, ...comment } : c)) }
    : t));
}

/** A comment gone, and its thread with it when it was the last. */
export function withoutComment(threads, commentId) {
  return threads
    .map((t) => (t.comments.some((c) => c.id === commentId) ? { ...t, comments: t.comments.filter((c) => c.id !== commentId) } : t))
    .filter((t) => t.comments.length > 0);
}

/** The pending review discarded: its comments gone, and threads left empty. */
export function withoutPending(threads) {
  return threads
    .map((t) => (t.comments.some((c) => c.state === "pending") ? { ...t, comments: t.comments.filter((c) => c.state !== "pending") } : t))
    .filter((t) => t.comments.length > 0);
}

// After an unknown outcome of x or shift-d, the next poll that started
// after the change ended says what happened (spec: "No answer. Checking…").
// With no such poll in CHECK_MS (polls failing, new commits), it's let go,
// and said so.

export const CHECK_MS = 60000;
//
//   { kind: "resolve", thread, want }  the thread's resolved state now
//   { kind: "delete", comment, unreadUntil? }  whether the comment is still
//                                      there; unreadUntil: its hold when the
//                                      delete went (reads lag creates, A4)

/**
 * What a poll's threads say about a change whose outcome wasn't known.
 * @param {{ kind: "resolve", thread: string, want: boolean } | { kind: "delete", comment: string }} check
 * @param {any[]} threads
 * @returns {{ text: string, err: boolean }}
 */
export function checked(check, threads) {
  if (check.kind === "resolve") {
    const t = threads.find((x) => x.id === check.thread);
    if (!t) return { text: "That thread is gone from the PR.", err: true };
    if (t.resolved === check.want) return { text: `It went through: ${check.want ? "resolved" : "unresolved"}.`, err: false };
    return { text: `It didn't go through: still ${t.resolved ? "resolved" : "unresolved"}. Click it again to try again.`, err: true };
  }
  const there = threads.some((t) => t.comments.some((c) => c.id === check.comment));
  return there ? { text: "It didn't go through: the comment is still there. Delete tries again.", err: true } : { text: "It went through: deleted.", err: false };
}

/**
 * What a poll says of the checks due: read from the poll's own threads
 * (GitHub's word, not what's held here). One whose thread or comment the
 * poll lacks while the poll has `more`, or whose thread is still held (sent,
 * not read back yet), can't be told: it waits for a later poll, and is let
 * go after CHECK_MS like any other.
 * @param {any[]} checks
 * @param {{ threads?: any[], more?: boolean }} poll
 * @param {Map<string, number>} held
 * @param {number} startedAt when the poll began
 * @returns {{ said: { text: string, err: boolean } | null, left: any[] }}
 */
export function answerChecks(checks, poll, held, startedAt) {
  const threads = poll.threads ?? [];
  const known = (c) => {
    const there = c.kind === "resolve"
      ? threads.some((t) => t.id === c.thread)
      : threads.some((t) => t.comments.some((x) => x.id === c.comment));
    if (there || poll.more) return there;
    // Absent says nothing of what was just sent and not read back yet: a
    // thread still held, or a comment that was when its delete went.
    return c.kind === "resolve" ? !held.has(c.thread) : !(c.unreadUntil > startedAt);
  };
  const due = checks.filter((c) => startedAt >= c.after && known(c));
  const left = checks.filter((c) => !due.includes(c));
  return { said: due.length ? checked(due[due.length - 1], threads) : null, left };
}

/**
 * A file's viewed mark once its `viewed` or `unviewed` send ended.
 * @param {"ok" | "refused" | "unknown"} kind
 * @param {string} was
 * @param {string} to
 */
export function viewedAfter(kind, was, to) {
  // Unknown: it may be marked or not. Left as asked, and the line says so.
  return kind === "refused" ? was : to;
}

// Who changed while the Files tab had something out (main's settle drops the
// view: its pending review, threads and checks are another account's), or
// whoever it was signed out (`signedOut`). What was sent, or being checked,
// is said not known before it goes, with where to look first. Drafts stay
// (they're written as the view closes). main holds what's said (noteLines).
//
//   composer / dialog sending or checking ─► "your comment", "your review"…
//   a check left (x, shift-d unknown) ─────► "a resolve", "a delete"
//   another change out (x, shift-d, v) ────► "a change"
//   none, but the composer or dialog open ─► the tab started over, text kept

const COMPOSED = { comment: "your comment", reply: "your reply", edit: "your edit" };
const OUT = new Set(["sending", "checking"]);

/**
 * @param {{ sending: boolean, composer: { phase: string, kind: string } | null,
 *   dialog: { phase: string, kind: string } | null, checks: any[], signedOut?: boolean }} s
 * @returns {string} "" when there's nothing to say
 */
export function leaveNote({ sending, composer, dialog, checks, signedOut = false }) {
  const now = signedOut ? "Signed out of GitHub now" : "Signed in as someone else now";
  const what = [];
  if (composer && OUT.has(composer.phase)) what.push(COMPOSED[composer.kind] ?? "your comment");
  if (dialog && OUT.has(dialog.phase)) what.push(dialog.kind === "discard" ? "the discard" : "your review");
  for (const c of checks) what.push(c.kind === "resolve" ? (c.want ? "a resolve" : "an unresolve") : c.kind === "delete" ? "a delete" : "a change");
  // Out with neither the composer's nor the dialog's: x, shift-d or v.
  if (sending && composer?.phase !== "sending" && dialog?.phase !== "sending") what.push("a change");
  if (what.length) {
    const which = what.length === 1 ? what[0] : `${what.length} changes`;
    return `${now}: check the PR on GitHub before sending again. Not known whether ${which} went through.`;
  }
  if (composer || dialog) return `${now}, so the Files tab started over. What you typed is kept as a draft.`;
  return "";
}

// What main's settle says once who changed under the PR screen, past what
// leaveNote held (`held`), and whether a PR opened straight is read again.
// The user is always told why the screen changed:
//
//   signed out ──► status's own words; nothing read (no one to read it as:
//                  it would fail at once and say "not connected" instead)
//   someone else ► read again; said so, unless a held note already says it

/**
 * @param {{ signedOut: boolean, direct: boolean, held: boolean, statusErr: string }} s
 * @returns {{ reread: boolean, err: string, flash: string }}
 */
export function whoChangedSays({ signedOut, direct, held, statusErr }) {
  if (signedOut) return { reread: false, err: statusErr, flash: "" };
  if (held) return { reread: direct, err: "", flash: "" };
  const flash = direct ? "Signed in as someone else now: the PR is read again as them." : "Signed in as someone else now, so the lists started over.";
  return { reread: direct, err: "", flash };
}

// The popup's foot: what's held (main's hold: leaveNote's, until dismissed
// or the user leaves the screen it's on) first, then what's said now, the
// busy line before an error before a flash. Nothing said replaces a held
// line: it shows under it.
//
//   held… ─────────────► each its own line, kept
//   busy | err | flash ─► one line, the next `say` replaces it

/**
 * @typedef {{ text: string, kind: "held" | "busy" | "err" | "flash" }} NoteLine
 * @param {{ held: string[], busy: string, err: string, flash: string }} s
 * @returns {NoteLine[]}
 */
export function noteLines({ held, busy, err, flash }) {
  /** @type {NoteLine[]} */
  const lines = held.map((text) => ({ text, kind: "held" }));
  if (busy) lines.push({ text: busy, kind: "busy" });
  else if (err) lines.push({ text: err, kind: "err" });
  else if (flash) lines.push({ text: flash, kind: "flash" });
  return lines;
}

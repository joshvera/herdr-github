// How the Files changed tab draws what its lists hold: a row of the tree,
// and the diff's items (a row, a thread's first line, an outdated thread's
// hunk, a piece of a comment, a thread's buttons, the room a comment being
// edited leaves for its text box). All of it is drawn inside
// a virtual list's renderer, so nothing here takes a handler (no on_click,
// no on_link_click): clicks reach the list's on_item_click, and a button is
// drawn at the box diffbuttons.js gives it, which is how the view knows a
// click was on it.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { tint, ago, icon, chip, MONO } from "./look.js";
import { statusMark } from "./filetree.js";
import { threadWhere } from "./diffitems.js";
import { GUTTER, buttonsOf } from "./diffbuttons.js";

export const TREE_ROW_H = 24;
// A thread's box starts this far in from the rows' left edge.
export const INDENT = 24;
// The cursor's bar, at every item's left.
export const BAR_W = 3;
// What a thread's box keeps clear at the list's right.
export const THREAD_MR = 12;

// A row of the tree: a folder, or a file with its status, open threads
// and viewed mark. Drawn inside the list: no handlers.
export function treeRow(o, r, on) {
  const pad = 6 + r.depth * 12;
  if (r.kind === "dir") {
    return h_flex().h(TREE_ROW_H).pl(pad).pr(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(o.dim).child(`${r.name}/`));
  }
  const f = r.file;
  const mark = statusMark(f.status);
  return h_flex().h(TREE_ROW_H).pl(pad).pr(6).gap(6).items_center().rounded(5)
    .when(on, (el) => el.bg(tint(o.accent, 0.16)))
    .child(div().flex_none().w(12).font_family(MONO).text_size(11).text_color(o[mark.tone]).child(mark.letter))
    .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(on ? o.fg : o.muted).child(r.name))
    .children(threadMarks(o, f.talk ?? f.open, f.pending ?? 0, 11))
    .child(viewedMark(o, f));
}

// A file's comments, as two marks: a bubble with its unresolved threads
// others can see, and the pending ring with the viewer's comments not yet
// submitted. Either, both or neither.
export function threadMarks(o, talk, pending, size) {
  const mark = (glyph, color, n) => h_flex().flex_none().gap(3).items_center().text_size(size).text_color(color)
    .child(icon(glyph, color, size)).child(div().child(String(n)));
  return [talk > 0 && mark("comment", o.muted, talk), pending > 0 && mark("need", o.work, pending)].filter(Boolean);
}

// A file's viewed mark: a check; viewed, then changed; or an empty box.
export function viewedMark(o, f) {
  if (f.viewed === "viewed") return icon("check", o.review, 12);
  if (f.viewed === "dismissed") return icon("idle", o.work, 12);
  return div().flex_none().w(10).h(10).mx(1).rounded(2).border_1().border_color(o.dim);
}

// One item of the diff: a row or a piece of a thread, with the cursor's
// bar at its left; `drafted`, a draft of yours waits on it. Drawn inside
// the list: no handlers.
// `armed`: its Delete was clicked, and waits for the second click.
export function diffItem(o, it, on, drafted = false, armed = false) {
  const bar = div().flex_none().w(BAR_W).h_full().when(on, (el) => el.bg(o.accent));
  const body = it.kind === "row" ? row(o, it.row, on, drafted)
    : it.kind === "thread" ? threadHead(o, it, on, drafted)
    : it.kind === "hunk" ? hunk(o, it)
    : it.kind === "actions" ? actions(o, it, on)
    : it.kind === "editor" ? editor(o, it)
    : comment(o, it, on);
  // A row's + is drawn on the cursor's row only (a click in any row's
  // gutter still comments there).
  const buttons = buttonsOf(it).filter((b) => b.id !== "comment" || on);
  // A thread sits on its line's colour, as on GitHub: added green, deleted
  // red, context none.
  const under = it.kind !== "row" && (it.under === "add" ? o.review : it.under === "del" ? o.fix : null);
  return h_flex().relative().h(it.h).w_full().overflow_hidden().items_stretch()
    .when(Boolean(under), (el) => el.bg(tint(under, 0.12)))
    .child(bar).child(body)
    .children(buttons.map((b) => button(o, b, armed)));
}

// One of an item's buttons, at its box (diffbuttons.js). It takes no
// handler (nothing in the list can): the view works out which box a press
// landed in. Asked to confirm, Delete says so.
function button(o, b, armed) {
  const ask = b.id === "delete" && armed;
  const plus = b.id === "comment";
  const big = b.id === "reply" || b.id === "resolve";
  return h_flex().absolute().top(b.y).w(b.w).h(b.h).items_center().justify_center().cursor_pointer()
    .when(b.x !== undefined, (el) => el.left(b.x))
    .when(b.x === undefined, (el) => el.right(b.r))
    .when(plus, (el) => el.rounded(4).bg(o.accent).text_size(13).font_semibold().text_color(o.surface))
    .when(!plus, (el) => el.rounded(big ? 6 : 5).border_1().border_color(ask ? o.fix : o.line)
      .bg(ask ? tint(o.fix, 0.16) : big ? o.surface : o.raised)
      .text_size(big ? 11.5 : 11).font_medium().text_color(ask ? o.fix : big ? o.fg : o.muted))
    .child(ask ? "Delete?" : b.label);
}

// The "draft" mark: a draft of yours, not sent, on this line or thread.
const draftMark = (o) => div().flex_none().px(5).rounded(4).bg(tint(o.work, 0.14)).text_size(10.5).text_color(o.work).child("draft");

function row(o, r, on, drafted) {
  const num = (n) => div().flex_none().w(36).text_right().text_color(o.dim).child(n ? String(n) : "");
  const base = h_flex().flex_1().min_w(0).h_full().items_center().gap(8).pl(GUTTER).pr(8).font_family(MONO).text_size(11.5)
    .when(on, (el) => el.bg(tint(o.accent, 0.2)));
  if (r.kind === "hunk") return base.when(!on, (el) => el.bg(o.sunk)).child(div().flex_1().min_w(0).truncate().pl(8).text_color(o.dim).child(r.text));
  if (r.kind === "note") return base.child(div().flex_1().min_w(0).truncate().pl(92).italic().text_color(o.dim).child(r.text));
  const sign = r.kind === "add" ? ["+", o.review, tint(o.review, 0.12)] : r.kind === "del" ? ["-", o.fix, tint(o.fix, 0.12)] : [" ", o.dim, null];
  return base.when(!on && Boolean(sign[2]), (el) => el.bg(sign[2]))
    .child(num(r.old)).child(num(r.new))
    .child(div().flex_none().w(10).text_color(sign[1]).child(sign[0]))
    .child(div().flex_1().min_w(0).truncate().text_color(o.fg).child(r.text || " "))
    .when(drafted, (el) => el.child(draftMark(o)));
}

// A thread's state: resolved; only the viewer's pending comments (the
// ring, as in the tree); else a bubble.
function threadIcon(o, t) {
  if (t.resolved) return icon("check", o.review, 12);
  return t.comments.length > 0 && t.comments.every((c) => c.state === "pending") ? icon("need", o.work, 12) : icon("comment", o.muted, 12);
}

// A thread's first line: where it is, its state, who, how many; folded,
// the start of its first comment too.
function threadHead(o, it, on, drafted) {
  const t = it.t;
  const first = t.comments[0];
  const n = t.comments.length;
  // Its words stop short of the Hide or Show drawn over the line's end.
  return h_flex().flex_1().min_w(0).ml(INDENT).mr(12).mt(4).pl(10).pr(64).items_center()
    .bg(on ? tint(o.accent, 0.16) : o.raised).border_1().border_color(on ? o.accent : o.line)
    .when(it.last, (el) => el.rounded(8).mb(0))
    .when(!it.last, (el) => el.rounded_t(8).border_b_0())
    .child(h_flex().flex_1().min_w(0).h_full().overflow_hidden().gap(8).items_center()
    .child(threadIcon(o, t))
    .child(div().flex_none().font_family(MONO).text_size(11.5).text_color(o.muted).child(threadWhere(t) || "thread"))
    .when(t.outdated, (el) => el.child(chip(o, `out-${t.id}`, ["outdated"], { color: o.work })))
    .when(t.resolved, (el) => el.child(div().flex_none().text_size(11.5).text_color(o.review).child("resolved")))
    .when(drafted, (el) => el.child(draftMark(o)))
    .child(div().flex_none().text_size(12).font_medium().text_color(o.fg).child(first?.author ?? ""))
    .child(div().flex_none().text_size(11.5).text_color(o.dim).child(n === 1 ? "1 comment" : `${n} comments`))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(o.dim)
      .child(it.folded ? (first?.body ?? "").split("\n").find((l) => l.trim()) ?? "" : "")));
}

// A thread's last line: room for its buttons (Reply, Resolve conversation).
function actions(o, it, on) {
  return div().flex_1().min_w(0).ml(INDENT).mr(12).mb(6).bg(on ? tint(o.accent, 0.08) : o.raised)
    .border_1().border_color(o.line).rounded_b(8);
}

// What an outdated thread was about: the end of its hunk.
function hunk(o, it) {
  return v_flex().flex_1().min_w(0).ml(INDENT).mr(12).px(10).py(5).bg(o.sunk).border_l_1().border_r_1().border_color(o.line)
    .when(it.last, (el) => el.border_b_1().rounded_b(8).mb(6))
    .font_family(MONO).text_size(11)
    .children(it.lines.map((l) => h_flex().h(18).gap(6).items_center()
      .when(l.kind !== "ctx", (el) => el.bg(tint(l.kind === "add" ? o.review : o.fix, 0.12)))
      .child(div().flex_none().w(10).text_color(l.kind === "add" ? o.review : l.kind === "del" ? o.fix : o.dim).child(l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "))
      .child(div().flex_1().min_w(0).truncate().text_color(o.muted).child(l.text))));
}

// A comment of a review not yet submitted: only you see it. Marked once
// per comment, as GitHub does; the header's chip counts them.
const pendingMark = (o) => h_flex().flex_none().h(18).px(7).gap(4).items_center().rounded_full()
  .border_1().border_color(o.work).text_size(11).font_medium().text_color(o.work)
  .child(div().w(6).h(6).rounded_full().bg(o.work)).child("Pending");

// Where a comment being edited was: the thread's box goes on behind the
// text box the view draws over it (a list can't hold one).
function editor(o, it) {
  return div().flex_1().min_w(0).ml(INDENT).mr(THREAD_MR).bg(o.raised).border_l_1().border_r_1().border_color(o.line)
    .when(it.last, (el) => el.border_b_1().rounded_b(8).mb(6));
}

// A comment's first line: who, when, and Pending while only you see it.
export function commentHead(o, c) {
  return h_flex().flex_none().h(18).gap(8).items_center()
    .child(div().text_size(12).font_semibold().text_color(o.fg).child(c.author || "someone"))
    .child(div().text_size(11.5).text_color(o.dim).child(ago(c.created)))
    .when(c.state === "pending", (el) => el.child(pendingMark(o)));
}

// A piece of a comment: its author and age first (its Edit and Delete are
// drawn over that line's end), then its Markdown.
function comment(o, it, on) {
  const c = it.c;
  return v_flex().flex_1().min_w(0).ml(INDENT).mr(12).px(12).pt(it.first ? 6 : 0).pb(8).gap(4).overflow_hidden()
    .bg(on ? tint(o.accent, 0.08) : o.raised).border_l_1().border_r_1().border_color(o.line)
    .when(it.last, (el) => el.border_b_1().rounded_b(8).mb(6))
    .when(it.first, (el) => el.child(commentHead(o, c)))
    .when(Boolean(it.text), (el) => el.child(markdown(o, it)));
}

// A comment's Markdown, as the PR screen draws its description; its plain
// text when Markdown can't be drawn here.
function markdown(o, it) {
  try {
    return TextView.markdown(`md-${it.key}`, it.text).text_size(12.5).text_color(o.muted);
  } catch {
    return div().text_size(12.5).text_color(o.muted).child(it.text);
  }
}

// The buttons drawn inside the diff's list, and which one a press landed on.
// No gpui imports, so node can run its rules.
//
// Nothing drawn inside a virtual list can take a handler: the list says only
// which item was clicked. So every button there has a box written down here,
// in its item's own box. filesdraw.js draws each button at exactly its box,
// and files.js asks which box a press landed in.
//
//   row      [+]  140  142 + timeout: .seconds(20))     + : comment on the line
//   thread   ● line 142 · jonas · 2 comments     [Hide]  Hide, Show: fold it
//   comment  sam · 1h ago  (Pending)    [Edit] [Delete]  on a comment of yours
//   actions  [Reply] [Resolve conversation]              the thread's last line

import { commentable } from "./reviewkeys.js";

// How far outside its box a press still counts.
const SLOP = 2;
// A diff row's left gutter, kept clear for its +.
export const GUTTER = 20;

const SMALL = { y: 6, h: 18 };
const WIDTH = { edit: 40, delete: 58, show: 46, hide: 44, reply: 52, resolve: 146, unresolve: 160 };
const GAP = 8;

/**
 * @typedef {{ id: "comment" | "fold" | "edit" | "delete" | "reply" | "resolve", label: string,
 *   y: number, w: number, h: number, x?: number, r?: number }} Box
 *   Where a button is in its item: `x` from the item's left edge, or `r`,
 *   its right edge from the item's right edge.
 */

/**
 * The buttons a list item has (diffitems.js), left to right.
 * @param {any} it
 * @returns {Box[]}
 */
export function buttonsOf(it) {
  const t = it?.t;
  switch (it?.kind) {
    case "row":
      return commentable(it.row) ? [{ id: "comment", label: "+", x: 4, y: 2, w: 16, h: 16 }] : [];
    case "thread": {
      const w = it.folded ? WIDTH.show : WIDTH.hide;
      return [{ id: "fold", label: it.folded ? "Show" : "Hide", r: 23, y: 8, w, h: SMALL.h }];
    }
    case "comment": {
      // Only on the viewer's own: GitHub lets a repo's admin edit and
      // delete anyone's comment, and a stray click shouldn't.
      if (!it.first || t?.local || !it.c?.mine) return [];
      const out = [];
      let r = 25;
      for (const id of /** @type {const} */ (["delete", "edit"])) {
        if (!(id === "edit" ? it.c?.canEdit : it.c?.canDelete)) continue;
        out.unshift({ id, label: id === "edit" ? "Edit" : "Delete", r, ...SMALL, w: WIDTH[id] });
        r += WIDTH[id] + GAP;
      }
      return out;
    }
    case "actions": {
      if (!t || t.local) return [];
      const out = [];
      let x = 40;
      if (t.canReply) {
        out.push({ id: "reply", label: "Reply", x, y: 6, w: WIDTH.reply, h: 22 });
        x += WIDTH.reply + GAP;
      }
      if (t.resolved ? t.canUnresolve : t.canResolve) {
        const w = t.resolved ? WIDTH.unresolve : WIDTH.resolve;
        out.push({ id: "resolve", label: t.resolved ? "Unresolve conversation" : "Resolve conversation", x, y: 6, w, h: 22 });
      }
      return out;
    }
    default:
      return [];
  }
}

/**
 * The button of `it` at (x, y) in its own box, `width` wide; or null.
 * @param {any} it
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @returns {Box["id"] | null}
 */
export function buttonAt(it, x, y, width) {
  for (const b of buttonsOf(it)) {
    const left = b.x ?? width - b.r - b.w;
    if (x >= left - SLOP && x <= left + b.w + SLOP && y >= b.y - SLOP && y <= b.y + b.h + SLOP) return b.id;
  }
  return null;
}

/**
 * The button a click on item `i` pressed. `press`: where the press landed
 * in the list's box and how wide that is; `scrollY`: how far the list has
 * scrolled. Null when there's no press to go by, or it wasn't on a button.
 * @param {{ h: number }[]} items the list's
 * @param {number} i the item clicked
 * @param {{ x: number, y: number, width: number } | null | undefined} press
 * @param {number} scrollY
 * @returns {Box["id"] | null}
 */
export function pressedButton(items, i, press, scrollY) {
  if (!press || !items[i] || ![press.x, press.y, press.width, scrollY].every(Number.isFinite)) return null;
  let top = -scrollY;
  for (let n = 0; n < i; n++) top += items[n].h;
  return buttonAt(items[i], press.x, press.y - top, press.width);
}

/**
 * Where a press landed in the box that took it, from the event: its own
 * `local_position`, else its place in the window less the box's. An event
 * is in window px and the list's heights in the px a script writes, so
 * all of it is divided by the app's `zoom`.
 * @param {{ position?: { x: number, y: number }, local_position?: { x: number, y: number },
 *   bounds?: { x: number, y: number, width: number, height: number } }} e
 * @param {number} width the list's (in script px), when the event doesn't say
 * @param {number} [zoom] settings().zoom
 * @returns {{ x: number, y: number, width: number } | null}
 */
export function pressOf(e, width, zoom = 1) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const at = e?.local_position ?? (e?.position && e.bounds ? { x: e.position.x - e.bounds.x, y: e.position.y - e.bounds.y } : null);
  if (!at) return null;
  return { x: at.x / z, y: at.y / z, width: e.bounds?.width ? e.bounds.width / z : width };
}

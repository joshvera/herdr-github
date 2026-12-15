// What a key does on a pull request's screen, by the tab shown. No imports,
// so the rules can be run on their own.
//
// No key is a letter or a digit: what changes the PR, opens a link or
// reloads is a button on the screen. The keys left are the ones any list
// has.
//
//   key ──► Files tab? ──► its view first (files.key) ──► declined ──┐
//                                                                     ▼
//          held? ──► only moves (↑ ↓) and tabs; a menu sees to its own
//          menu open on Overview? ──► the menu (tab, shift-tab still switch)
//          tab, shift-tab ──► the tabs        cmd-r ──► reload
//          Checks ──► ↑ ↓, enter (its run)

// The PR screen's tabs, in order.
export const PR_TABS = [
  { id: "overview", label: "Overview" },
  { id: "checks", label: "Checks" },
  { id: "files", label: "Files changed" },
];

const CHECK_KEYS = new Set(["up", "down", "enter"]);
// Where a held key never goes, past its press: a repeat comes before the
// first has shown what it did. Moves still repeat: ↑ ↓ on Checks.
const ONCE = new Set(["reload", "checks", "tab"]);
const MOVES = new Set(["up", "down"]);

// The tab `k` goes to from `tab`, or null when it's no tab key.
export function tabFor(k, tab) {
  const i = PR_TABS.findIndex((t) => t.id === tab);
  if (k === "tab") return PR_TABS[(i + 1) % PR_TABS.length].id;
  if (k === "shift-tab") return PR_TABS[(i + PR_TABS.length - 1) % PR_TABS.length].id;
  return null;
}

// Where a key goes once the Files view (when shown) has declined it:
// "menu", "tab", "reload", "checks", "ignore" (taken, does nothing), or
// null (not this screen's). `held`: a repeat.
export function prRoute(k, tab, menuOpen, held = false) {
  const to = route(k, tab, menuOpen);
  return held && ONCE.has(to) && !MOVES.has(k) ? "ignore" : to;
}

function route(k, tab, menuOpen) {
  if (menuOpen && tab === "overview") return k === "tab" || k === "shift-tab" ? "tab" : "menu";
  if (tabFor(k, tab)) return "tab";
  if (k === "cmd-r") return "reload";
  if (tab === "checks") return CHECK_KEYS.has(k) ? "checks" : null;
  return null;
}

# GitHub

Your pull requests in one popup, sorted by whose move it is: yours, the ones waiting on your review, and this repo's. Open one to see whether it can merge and why not, with its failing checks, reviews and conversation; merge it, auto-merge it or send it through the merge queue, or flip it between draft and ready. One key gives any PR a worktree in a space of its own, forks included, and one more starts Claude Code on it. Every PR shows the agents working on it and links to its Linear issue.

![GitHub](preview.png)

Agents open pull requests faster than anyone can keep track of them. This
popup (⌘G) keeps them in one place, for every repo, whichever machine
you're on:

- **Whose move it is.** Yours, the ones waiting on your review, and the
  shown space's repo's, grouped: to review, needs fixing, ready to merge,
  waiting, drafts. Each with its branch, checks, review, size, auto-merge
  or place in the merge queue, labels, worktree and agents.
- **Can it merge, and if not, why not,** in one line, with the failing
  checks by name, the reviewers, and the description and conversation.
- **Its code, with its review threads,** without a checkout: the changed
  files as a tree, one file's diff, and each thread between the lines it's
  on. The arrows move by line, and with ⌥ or ⌘ by unresolved thread or by
  file.
- **Review it as on GitHub, with buttons where GitHub has them:** a + on a
  line to comment, Reply and Resolve conversation under a thread, Edit and
  Delete on your comments, a Viewed checkbox on each file, and Review
  changes to submit as Comment, Approve or Request changes.
- **Merge from here:** any method the repo allows, auto-merge, or its merge
  queue; then delete the branch and remove the worktree. Draft ↔ ready with
  a button.
- **A worktree with an agent on it, in one click:** made from the PR's head
  (forks included) on the machine with the checkout, opened as a space,
  with Claude Code asked to look at the PR.
- **Every PR knows its agents:** the one that opened it and any that worked
  on it since, a click away, or resumed if closed.
- **Nothing else to install** but gh, signed in somewhere.

## What it is

A popup mod (`mod.json`: an overlay popup at the top, 80% of the window),
opened with ⌘G. It's the Herdr app's side of
[herdr-github](https://github.com/joshvera/herdr-github), whose code does
the work.

## Installing it (for the agent adding it)

1. Copy `mods/github/` to `~/.config/herdr-app/mods/github/`.
2. Merge `keys.json` into the person's: add its sections and keys; ask
   before replacing a key they already bind to something else.
3. `herdr-app check ~/.config/herdr-app/mods/github`.

**Already installed? That's an update, not a clash.** If `mods/github/`
exists and is this mod (its `main.js` sets `GITHUB_VERSION` and fetches
herdr-github), replace its files with these, in place: don't install a
second copy under another name. Its keys are merged already; step 2 only
adds any new ones.

**A different mod named `github`?** Then rename this one, and everything
that names it follows: the folder; `ICONS` in `look.js`
(`mods/<name>/icons`); in `keys.json`, the section `mod:github` and its
action `github.escape`, and `mod.open:github`. Recap opens a pull request
in a mod named `github`: renamed, it opens them in the browser instead.

That's all. **Don't install herdr-github, or anything else, on any
machine:** the mod fetches the herdr-github release it needs onto each
machine it works on by itself, the first time. What it needs there:
[gh](https://cli.github.com), signed in (`gh auth login`) on at least one
machine (it finds which); git; and `curl`, `tar` and `sha256sum` or
`shasum`, which macOS and Linux have. If gh isn't signed in anywhere, tell
the person to run `gh auth login`; don't do it for them.

To see that it works: open it (⌘G). The first opening takes a few seconds
longer while herdr-github is fetched; afterwards it's in
`~/.local/share/herdr-github/app/<version>/` there, and the lists fill. A
machine that isn't signed in is skipped; with none signed in, the popup
says so.

**Working on herdr-github itself?** Put `dev.json` in the installed mod's
folder (`~/.config/herdr-app/mods/github/dev.json`) with
`{"bin": "/absolute/path/to/herdr-github"}`: requests on this computer then
run that build instead of the release. Other machines still fetch the
release. It's never part of the repo's copy, so reinstalling over the mod
folder keeps it unless the folder is deleted first.

## What it does, and asks

- Runs `herdr-github app` (one JSON request in, one answer out) through
  `exec(…, { on: machine })` on the machine where gh is signed in: the
  lists (GitHub's search, as the TUI plugin's), a PR's screen, and changes
  to it: draft, ready, merge, auto-merge, the merge queue, deleting its
  branch. It borrows gh's token; it keeps none of its own.
- **Runs programs and reaches the network:** the first time it asks a
  machine, it downloads the herdr-github release it names
  (`GITHUB_VERSION` in `main.js`) from GitHub for that machine, checks it
  against the release's `checksums.txt`, and keeps it in
  `~/.local/share/herdr-github/app/<version>/`, apart from any TUI install.
- Reads the shown space's git remotes, to know its repo.
- **Worktrees:** on the machine of the shown space when it has a checkout
  of the PR's repo (else another machine with one), it fetches the PR's
  head and adds a worktree in `~/.herdr/worktrees/<repo>/<branch>` (as the
  app's own worktree mod does), then opens it with `space.new`; for Start,
  with the first installed agent from `knownAgents` (Claude Code first) and
  a first message asking it to look at the PR. With no checkout anywhere,
  it offers to clone the repo with `gh repo clone`, only when asked. After a
  merge it offers to remove the worktree (`git worktree remove`, never
  forced) and close its space.
- **Its agents:** reads Claude Code's transcripts on each machine with
  agents for the PRs each session worked on (herdr-github's `sessions`),
  and matches them to the app's agents by folder; a click goes to one with
  `agent.focus`, or resumes a closed one (`claude --resume`) in a space.
- Opens links with the system's browser and copies them to the clipboard.
- Keeps, in its own `localStorage`, which machine answered, the tab it was
  on and the worktrees it made; and its last lists in `github-cache.json` in
  the app's home, to show them at once on opening while fresh ones load.

## Its look

Recap's: colour only on state, from the theme's own roles (the ANSI green
for ready, the working colour for waiting, red for broken, magenta for
merged, the accent for what's asked of you). Drawn icons in `icons/`, 16px
with a 1.6 stroke, tinted with the text colour. Cards with a raised surface,
a shadow and an edge in their group's colour when chosen; details are
chips; whether it can merge is a callout in its tone. JetBrains Mono for
branches, numbers and keys.

## Keys (`keys.json`)

`cmd-g` opens it; `escape` leaves a menu, then a PR's screen (back to the
list, or to Recap if Recap opened it), then the popup. `cmd-r` reloads what's
shown. In the list: type to filter, ← → for the tabs, ↑ ↓ and Enter. On a PR,
`tab` / `shift-tab` cycle its three tabs (`keys.json` binds both to the mod,
since the app keeps them otherwise).

No key is a letter or a digit: what changes or opens something is a button
where it acts. The keys left only move, and only movement repeats when held:

| where | key | does |
|-------|-----|------|
| Files changed | ↑ ↓ | a line |
| | ⌥↑ ⌥↓ | the previous or next unresolved thread, across files |
| | ⌘↑ ⌘↓ | the previous or next file |
| | Enter | what the cursor's own button does: + on a line, Hide or Show on a thread |
| Checks | ↑ ↓, Enter | choose a check, open its run |
| a text box | ⌘↵, `escape` | send it, close it (what's typed is kept as a draft) |
| the files' filter | Enter, `escape`, ↑ ↓ | keep it, clear it, the previous or next file |
| a menu | ↑ ↓, Enter, `escape` | choose, do it, cancel |

The buttons, where GitHub has them:

- **A PR's top right:** Open on GitHub (on Files changed, the file's diff or
  the comment under the cursor), Copy link, Reload.
- **Overview:** Merge…, Convert to draft / Ready for review, Open worktree,
  Start an agent, each agent's row, its Linear issue.
- **Checks:** a button on each row opens its run.
- **Files changed:** Review changes (Finish your review · n, once comments
  are pending) at the right of the tabs; a + on the line under the cursor,
  and a click in any line's left gutter comments there; Hide / Show on a
  thread's first line; Reply and Resolve conversation (or Unresolve
  conversation) on its last; Edit and Delete on each comment of yours
  (Delete turns to "Delete?", and only a second click deletes); a Viewed
  checkbox and the arrows to the previous and next unresolved thread on the
  file's header; Next unviewed over the tree.
- **The comment box:** Cancel, and Start a review, Add review comment or
  Update comment.
- **The submit dialog:** Comment, Approve and Request changes to click, the
  button that says what it submits, Cancel, and Discard review…, which asks
  once more with a button that says how many comments go. No key discards.

A menu that comes on its own (cleaning up after a merge, a missing checkout)
opens on its do-nothing item, and a held key never chooses in any menu.

**As a pane.** `pane.split {direction, mod: "github", props: { pr: { host,
repo, number }, prTab? } }` shows one PR beside a terminal instead of over
it. There it never takes the keyboard by itself (`"focusable": true` lets
`pane.go` reach it), `escape` never leaves the PR, and `cmd-g` opens the
popup. `"pane": { "pr": true }` in `mod.json` says this copy can.
`github.demo` (with `herdr-app do`, while it's open) switches to a made-up
org for that opening.

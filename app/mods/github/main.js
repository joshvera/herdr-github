// Your pull requests in a popup: yours, the ones waiting on your review, and
// this repo's, grouped by whose move it is. Open one for whether it can
// merge and why not, its checks, reviews and the conversation; merge it (or
// auto-merge, or through its merge queue), toggle draft, and one key to a
// worktree for it in a space of its own, with an agent started on it.
//
// The work is herdr-github's (`app`), the TUI plugin's own code, run on the
// machine where gh is signed in. The mod fetches the herdr-github release it
// needs onto each machine it asks, the first time (on this computer, a local
// build in its place when dev.json names one).

import { View, div } from "gpui-kit";
import * as fs from "fs/promises";
import { v_flex, h_flex, InputState, TextareaState, Input, TextView, Scrollbar, v_virtual_list, VirtualListScrollHandle, ScrollHandle } from "gpui-base";
import { agents, panes, machines, spaces, run, exec, theme, appHome, props, closeOverlay, openOverlay, nextCommand, knownAgents, checking } from "herdr";
import { demoAgents, DEMO_REPO } from "./demo.js";
import { tones, tint, countPill, groupOf, toneColor, prLook, checkLook, ago, icon, chip, words, hint, btn, iconBtn, MONO } from "./look.js";
import { PR_TABS, tabFor, prRoute } from "./prkeys.js";
import { FilesView } from "./files.js";
import { sendOnce, MutationGate, MUTATION_TIMEOUT } from "./mutation.js";
import { reviewChip } from "./follow.js";
import { noteLines, whoChangedSays } from "./sent.js";
import { askSignedIn, mayLook } from "./reads.js";
import { Store } from "./store.js";
import { modKey } from "./modkeys.js";
import { whoOf, sameWho, mergeWho, empty, seed, listPatch, resolveRepo, pickedRepo, staleMark, stamper, takesOver, canAct } from "./cache.js";

// The herdr-github this mod is part of (its release; the repo's tests hold it
// to herdr-plugin.toml's version).
export const GITHUB_VERSION = "0.11.0-joshvera.2";

// Puts that release on a machine, once: from this fork's releases, into a
// folder of the fork's own version (joshvera-<version>), so it never touches
// a herdr-github installed for the TUI, nor mistakes an upstream build of the
// same version for its own. The archive for the machine's system is checked
// against the release's checksums before it's used. Prints the binary's path.
const PROVISION = String.raw`
v=$1
dest="$HOME/.local/share/herdr-github/app/joshvera-$v"
bin="$dest/herdr-github"
[ -x "$bin" ] && { printf '%s' "$bin"; exit 0; }
case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "no herdr-github for $(uname -s)" >&2; exit 1 ;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; arm64|aarch64) arch=arm64 ;; *) echo "no herdr-github for $(uname -m)" >&2; exit 1 ;; esac
name="herdr-github_$v""_$os""_$arch.tar.gz"
url="https://github.com/joshvera/herdr-github/releases/download/v$v"
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$url/$name" -o "$tmp/$name" && curl -fsSL "$url/checksums.txt" -o "$tmp/sums" || { echo "couldn't download herdr-github $v" >&2; exit 1; }
want=$(grep " $name\$" "$tmp/sums" | cut -d' ' -f1)
if command -v sha256sum >/dev/null 2>&1; then have=$(sha256sum "$tmp/$name" | cut -d' ' -f1); else have=$(shasum -a 256 "$tmp/$name" | cut -d' ' -f1); fi
[ -n "$want" ] && [ "$want" = "$have" ] || { echo "herdr-github $v didn't match its checksum" >&2; exit 1; }
tar -xzf "$tmp/$name" -C "$tmp" herdr-github || exit 1
mkdir -p "$dest" && mv "$tmp/herdr-github" "$bin.new" && chmod 755 "$bin.new" && mv "$bin.new" "$bin" || exit 1
printf '%s' "$bin"
`;

// A herdr-github built on this computer, to run in place of the release:
// `mods/github/dev.json` in the app's home, `{"bin": "/absolute/path"}`. Only
// for requests on this computer; other machines fetch the release as ever.
// Kept out of the repo (.gitignore), so it's never shipped.
const DEV = `${appHome()}/mods/github/dev.json`;

// A dev.json that's there but wrong: said as it is, never worked around by
// asking another machine instead.
class DevError extends Error {}

async function devBinary() {
  const text = await fs.readFile(DEV, "utf8").catch(() => null);
  if (text === null) return null;
  let bin;
  try {
    bin = JSON.parse(text)?.bin;
  } catch {
    throw new DevError(`${DEV} isn't JSON`);
  }
  if (typeof bin !== "string" || !bin.startsWith("/")) throw new DevError(`${DEV} needs {"bin": "/absolute/path"}`);
  const r = await exec("test", ["-x", bin]);
  if (r.code !== 0) throw new DevError(`${DEV} names ${bin}, which isn't an executable file`);
  return bin;
}

function provision(machine) {
  return exec("sh", ["-c", PROVISION, "sh", GITHUB_VERSION], { on: machine }).then((r) => {
    if (r.code !== 0 || !r.stdout.trim()) throw new Error(r.stderr.trim().split("\n").pop() || `herdr-github: exit ${r.code}`);
    return r.stdout.trim();
  });
}

const binaries = new Map();
function binary(machine) {
  const k = machine ?? "";
  if (!binaries.has(k)) {
    const p = (machine == null ? devBinary() : Promise.resolve(null)).then((dev) => dev ?? provision(machine));
    p.catch(() => binaries.delete(k));
    binaries.set(k, p);
  }
  return binaries.get(k);
}

// What herdr-github answered with an error: why, and what it means.
class AppError extends Error {
  constructor(res) {
    super(res.error);
    this.signedOut = res.signedOut ?? null;
    this.noCheckout = res.noCheckout ?? null;
    // The PR's head moved past the one the request named: read it again.
    this.stale = Boolean(res.stale);
  }
}

// A request that ran out of time: the machine answered, slowly. Shown as it
// is; asking another machine wouldn't make it faster.
class TimedOut extends Error {}

// exec's own limit when none is given.
const EXEC_TIMEOUT = 30000;

// One request to herdr-github on a machine (null: this one). `opts` go to
// exec (a longer `timeout`, in ms).
/** @param {{ timeout?: number }} [opts] */
async function ask(req, machine, opts = {}) {
  const bin = await binary(machine);
  const limit = opts.timeout ?? EXEC_TIMEOUT;
  const started = Date.now();
  let r;
  try {
    r = await exec("sh", ["-c", 'exec "$0" app "$1"', bin, JSON.stringify(req)], { ...opts, on: machine });
  } catch (e) {
    // exec rejects the same way for a timeout and an unreachable machine;
    // only the time it took tells them apart.
    if (Date.now() - started >= limit - 250) throw new TimedOut(`herdr-github didn't answer within ${Math.round(limit / 1000)}s`);
    throw e;
  }
  let res;
  try {
    res = JSON.parse(r.stdout);
  } catch {
    throw new Error(r.stderr.trim().split("\n").pop() || `herdr-github: exit ${r.code}`);
  }
  if (res?.error) throw new AppError(res);
  return res;
}

// A request that can take longer than a command may (a worktree's fetch, a
// clone): run as a job there, and asked after until it's done.
async function job(req, machine, limitMs = 10 * 60000) {
  const { job: id } = await ask({ ...req, bg: true }, machine);
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    await exec("sleep", ["1"]).catch(() => {});
    const res = await ask({ op: "job", job: id }, machine);
    if (res.done) {
      if (res.result?.error) throw new AppError(res.result);
      return res.result;
    }
  }
  throw new Error("it's taking too long; it carries on in the background");
}

const TABS = [
  { id: "mine", label: "Mine", icon: "person" },
  { id: "review", label: "Review requested", short: "Review", icon: "need" },
  { id: "repo", label: "This repo", icon: "pr" },
];

// A ticket's key in a branch or title ("sam/hal-212-merge", "HAL-212: …"), as
// Recap finds one: its Linear issue, a link to the Linear mod.
const TICKET = /(?:^|[^a-z0-9])([a-z][a-z0-9]{1,9})-([1-9][0-9]{0,5})(?=[^a-z0-9]|$)/gi;
const NOT_TICKETS = new Set(("phase step part pr v version release issue fix bug test try attempt wave stage sprint " +
  "week day round batch task milestone iteration option plan draft rev").split(" "));
function ticketKey(...texts) {
  for (const s of texts) {
    for (const m of (s ?? "").matchAll(TICKET)) {
      if (!NOT_TICKETS.has(m[1].toLowerCase())) return `${m[1].toUpperCase()}-${m[2]}`;
    }
  }
  return null;
}

// GitHub's and Linear's magic words in a PR's description ("Fixes HAL-212"):
// the issue it closes, when its branch and title don't say.
const MAGIC = /\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|part of|refs?)\s+([A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]{0,5})\b/i;
const issueOf = (pr, body) => ticketKey(pr?.head, pr?.title) ?? (MAGIC.exec(body ?? "")?.[1]?.toUpperCase() || null);

// The list's heights: a heading's, a pull request's card (and a gap), a
// repo's row, and the most it takes before it scrolls.
const HEADING_H = 30;
const CARD_H = 74;
const REPO_H = 36;
const LIST_H = 560;

// The PR screen's: its tabs' height (each as tall), Overview's side's width.
const PR_BODY_H = 440;
const SIDE_W = 280;

// Checks, in the order they're counted and listed: what needs you first.
const CHECK_ORDER = ["fail", "pending", "pass", "skip"];

const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);
const prID = (pr) => ({ host: pr.host, repo: pr.repo, number: pr.number });

// A GitHub remote's repo: git@host:owner/name, https://host/owner/name, ssh://.
function parseRemote(url) {
  const m = url.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)[:/]([^/]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? { host: m[1].toLowerCase(), owner: m[2], name: m[3] } : null;
}

const repoOfSpec = (spec) => {
  const [host, owner, name] = spec.split("/");
  return { host, owner, name };
};

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

export default class GitHub extends View {
  init(_props, cx) {
    const p = props() ?? {};
    // When it opened, and the tabs that have shown rows since: how long the
    // first rows take on each, logged once (render).
    this.openedAt = Date.now();
    // Beside the terminals, as a pane (pane.split {mod: "github", props}),
    // not over them as the popup: every overlay is told its id. A pane
    // never takes the keyboard by itself (the person is typing in the
    // terminal next to it), fills its pane, and has nothing to close. One
    // opened on a PR (a review's) stays on it: the lists are the popup's.
    this.pane = !p.overlay;
    this.home = this.pane && p.pr ? p.pr : null;
    this.firstRows = new Set();
    this.demo = Boolean(p.demo);
    this.screen = "list";
    this.tab = localStorage.getItem("tab") ?? "mine";
    this.lists = {};
    this.filter = "";
    this.at = 0;
    this.cur = null; // the PR open, as listed
    this.detail = null;
    // What's shown in `detail`: when its request was sent (`at`), whether
    // it's from the cache (`cached`: nothing may act on it), and why its
    // refresh failed (`error`).
    this.detailInfo = null;
    this.prTab = "overview"; // the PR screen's tab (PR_TABS)
    this.menu = null;
    this.parked = null; // a menu that came while Overview wasn't shown
    this.checkAt = 0; // the chosen check, on the Checks tab
    this.checkScroll = ScrollHandle.new();
    this.files = null; // the Files changed tab's view (files.js), one per PR opened
    this.flash = "";
    this.err = "";
    this.statusErr = ""; // the last status error said (statusFailed): only it is cleared or replaced by status
    // What must stay said (hold): a change not known to have gone when who
    // changed. Shown above what's said now, until dismissed or the user
    // leaves the screen it's on.
    this.notices = [];
    this.busy = "";
    this.acting = new Set(); // the PRs (keys) a change was sent for, until GitHub answers
    this.gate = new MutationGate(); // changes out, against which polls are ordered
    this.repo = null;
    this.picking = false; // the repo tab's list of repos
    this.repos = null;
    this.sessions = {};
    this.trees = JSON.parse(localStorage.getItem("trees") ?? "{}");
    this.login = "";
    this.on = null; // the machine gh is signed in on ("" here): the cache's, until status says
    // The cache (store.js, cache.js). `who`: who status said is signed in,
    // this opening; nothing is written before (`confirmed`), and `gen`
    // moves on when who changes, so answers asked for before are dropped.
    this.store = new Store();
    this.stamp = stamper(Date.now);
    this.cache = empty("lists");
    this.who = null;
    this.gen = 0;
    this.signedOut = false; // why gen last moved (forget): a sign-out, not someone else
    this.forgotSignOut = false; // this sign-out is forgotten already (statusFailed)
    this.confirmed = new Promise((resolve) => (this.confirm = resolve));
    this.width = 900;
    this.from = p.back ?? null; // the mod it was opened from, to go back to
    // Where esc goes back to, when another mod opened it on a PR: that mod,
    // on what it showed (Linear, on the issue).
    this.backTo = p.backTo ?? null;
    // With herdr-linear's mod installed, a PR's Linear issue opens there.
    this.linear = false;
    cx.spawn(async (cx) => {
      this.linear = (await fs.readFile(`${appHome()}/mods/linear/main.js`, "utf8").catch(() => null)) !== null;
      cx.notify();
    });

    this.keys = cx.focus_handle();
    // The list's scroll position, so the chosen row is kept in sight.
    this.scroll = VirtualListScrollHandle.new();
    this.input = InputState.new({ placeholder: "Type to filter…  ← → to change tabs" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.enter(cx));
    // The popup's filter keeps the keyboard; a pane's lets it go (a click
    // on the terminal beside it).
    if (!this.pane) {
      this.input.on("blur", (_e, cx) => {
        cx.timer.after(40, () => {
          if (this.screen === "list" && !this.closing) this.input.focus();
        });
      });
      this.input.focus();
      cx.timer.after(400, () => this.screen === "list" && this.input.focus());
    }

    // The Files tab's filter and its lists' positions: made here, as state
    // has to be, and handed to each PR's FilesView.
    const filter = InputState.new({ placeholder: "Filter files by path" });
    filter.on("change", (_e, cx) => this.files?.filterChanged(filter.value(), cx));
    filter.on("focus", (_e, cx) => this.files?.filterFocus(true, cx));
    filter.on("blur", (_e, cx) => this.files?.filterFocus(false, cx));
    filter.on("submit", (_e, cx) => this.files?.typingKey("enter", cx));
    // The composer's text box: grows with what's typed, 3 to 10 rows.
    const composer = TextareaState.new({ placeholder: "Write a comment. Markdown works." });
    composer.set_auto_grow(3, 10);
    composer.on("change", (_e, cx) => this.files?.composerChanged(composer.value(), cx));
    composer.on("focus", (_e, cx) => this.files?.composerFocus(true, cx));
    composer.on("blur", (_e, cx) => this.files?.composerFocus(false, cx));
    composer.on("submit", (e, cx) => this.files?.composerSubmit(e, cx));
    // The submit dialog's text box: the review's own text.
    const reviewBody = TextareaState.new({ placeholder: "Say something about the whole PR (optional)" });
    reviewBody.set_auto_grow(3, 8);
    reviewBody.on("change", (_e, cx) => this.files?.dialogBodyChanged(reviewBody.value(), cx));
    reviewBody.on("focus", (_e, cx) => this.files?.dialogFocus(true, cx));
    reviewBody.on("blur", (_e, cx) => this.files?.dialogFocus(false, cx));
    reviewBody.on("submit", (e, cx) => this.files?.dialogSubmit(e, cx));
    this.filesUI = { filter, composer, reviewBody, diffScroll: VirtualListScrollHandle.new(), treeScroll: VirtualListScrollHandle.new(), height: PR_BODY_H };

    cx.spawn(async (cx) => {
      await this.readCache(cx);
      if (p.pr) {
        this.openPR({ ...p.pr, key: `${p.pr.host}/${p.pr.repo}#${p.pr.number}`.toLowerCase(), title: `#${p.pr.number}`, labels: [] }, cx, true, !this.pane);
        // `prTab`: the tab to open it on ("files", for a review).
        if (p.prTab) this.setPrTab(p.prTab, cx);
      }
      await this.start(cx);
      cx.notify();
    });
    cx.timer.every(60000, (cx) => this.screen === "list" && !this.busy && this.loadAll(cx));
    // The open PR's Files tab follows it (files.js decides when to read).
    cx.timer.every(1000, (cx) => this.files?.tick(cx));
    // Status not confirmed yet (it failed), or confirmed but its machine
    // lost since (a person's search failed, `on` null: every automatic read
    // fails until one is found): ask again, or nothing is kept and nothing
    // is read. The one timer that looks while a PR is open: if it finds
    // someone else, settle says so on the screen the user lands on.
    cx.timer.every(60000, (cx) => {
      if (this.demo || (this.who && this.on != null)) return;
      cx.spawn(async (cx) => {
        try {
          await this.findGitHub();
          // Only the status error goes: not what the Files tab said meanwhile.
          if (this.err === this.statusErr) this.err = "";
          this.statusErr = "";
          this.loadMissing(cx);
        } catch (e) {
          this.statusFailed(e);
        }
        cx.notify();
      });
    });
    // The row the cursor rests on: its detail, fetched ahead (warm).
    this.rest = null;
    this.warming = false;
    this.settledGen = this.gen;
    cx.timer.every(200, (cx) => {
      this.settle(cx);
      this.warmTick(cx);
    });

    // Key bindings and `herdr-app do`: github.escape, github.tab,
    // github.backtab, github.demo, github.next, github.prev, github.reload,
    // github.close (⌘G here) and github.linear (⌘L here; see modkeys.js).
    // keys.json binds tab and shift-tab here: the app keeps them otherwise.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "escape") this.escape(cx);
        // pane.go came onto this pane (mod.json's focusable): the keyboard.
        else if (c === "focus") (this.screen === "list" ? this.input : this.keys).focus();
        else if (c === "close" || c === "linear") this.modKeyPressed(c === "close" ? "github" : c);
        else if (c === "tab" || c === "backtab") this.press(c === "tab" ? "tab" : "shift-tab", cx);
        else if (c === "demo") {
          this.demo = !this.demo;
          this.gen++;
          this.notices = [];
          this.lists = {};
          this.screen = "list";
          this.repo = null;
          this.trees = this.demo ? {} : JSON.parse(localStorage.getItem("trees") ?? "{}");
          await this.start(cx);
        } else if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1, cx);
        else if (c === "reload") this.reload(cx);
        cx.notify();
      }
    });
  }

  // ── where things run ───────────────────────────────────────────────────

  // The machine gh is signed in on: the one that answered last, else this
  // one, else each connected one in turn. One search at a time: the lists
  // asked for at once all wait on the same one.
  findGitHub() {
    return (this.finding ??= this.searchGitHub().finally(() => (this.finding = null)));
  }

  async searchGitHub() {
    const order = [this.on, "", ...machines().filter((m) => m.name && m.layout !== "unavailable").map((m) => m.name)];
    const tried = new Set();
    let last;
    // The account the cache is from has signed out on its machine: said on
    // whichever error is thrown last, not just that machine's.
    let cachedSignedOut = false;
    for (const m of order) {
      if (m == null || tried.has(m)) continue;
      tried.add(m);
      try {
        const s = await ask({ op: "status" }, m || null);
        const who = whoOf(m, s.hosts, Date.now());
        if (!who) {
          last = new Error(s.hosts.map((h) => h.error).join("; ") || "gh isn't signed in");
          // The account the cache is from has signed out there.
          if (m === this.cachedWho()?.machine) cachedSignedOut = true;
          continue;
        }
        this.on = m;
        this.login = who.hosts[0].login;
        this.confirmWho(who);
        return m || null;
      } catch (e) {
        if (e instanceof DevError) throw e;
        last = e;
      }
    }
    this.on = null;
    const e = last ?? new Error("no machine answered");
    e.cachedSignedOut = cachedSignedOut;
    throw e;
  }

  // The who of what's shown and kept: confirmed this opening, else the cache's.
  cachedWho() {
    return this.who ?? this.cache.who;
  }

  // Status said who is signed in. Another account than the one the cache
  // (or this opening) had: nothing shown or kept from before is theirs, so
  // it all goes, from the screen and both files, and the lists load again
  // (load, when its old answer comes back dropped).
  confirmWho(who) {
    const was = this.cachedWho();
    const same = was && sameWho(was, who);
    this.who = same ? mergeWho(was, who) : who;
    // Someone is signed in: status's error is over, and a later sign-out is
    // a new one (statusFailed).
    if (this.err === this.statusErr) this.err = "";
    this.statusErr = "";
    this.forgotSignOut = false;
    if (was && !same) {
      this.forget();
      this.store.write("lists", { who });
      this.store.write("details", { who });
    }
    this.confirm();
  }

  // Drops every list and cached detail shown, and every answer on its way.
  // `signedOut`: nobody is signed in now (statusFailed), rather than someone
  // else (confirmWho); settle says which.
  forget(signedOut = false) {
    this.signedOut = signedOut;
    this.gen++;
    this.lists = {};
    this.cache = empty("lists", this.who);
    this.forgetDetail();
  }

  // After forget() (which may run where there's no cx, inside a status
  // search): a PR opened from a list that's gone goes back to the list; one
  // opened straight (Recap, Linear) gets a fresh Files tab and asks for its
  // detail again; the lists load. Every 200 ms, at no cost when nothing was
  // forgotten.
  //
  // The Files tab's state (its pending review, "mine", the dialog) is the
  // other account's, and a change made from it must not go as the new one
  // (mutate refuses it too). What it had out is said not known before it
  // goes, and held (hold) on the screen the user lands on: nothing said
  // later replaces it. With nothing out, the user is still told why the
  // screen changed under them (sent.js whoChangedSays).
  settle(cx) {
    if (this.settledGen === this.gen) return;
    this.settledGen = this.gen;
    if (this.screen === "pr" && this.cur) {
      const note = this.files?.leave(this.signedOut) ?? "";
      const says = whoChangedSays({ signedOut: this.signedOut, direct: this.direct, held: Boolean(note), statusErr: this.statusErr });
      if (!this.direct) {
        this.files = null;
        this.toList(cx);
      } else {
        this.files = new FilesView(this, this.filesUI);
        if (this.prTab === "files") this.files.loadFiles(cx);
        // A live detail is the other account's as much as a cached one
        // (forgetDetail's): gone, so nothing acts on it until the new one.
        this.detail = null;
        this.detailInfo = null;
        this.menu = this.parked = null;
        // Owed because who changed, not asked for: it never looks again.
        if (says.reread) this.loadDetail(cx, "auto");
        if (!this.pane) this.keys.focus();
      }
      if (note) this.hold(note, cx);
      // After toList, which clears what's said.
      if (says.err) this.say(says.err, cx, true);
      else if (says.flash) this.say(says.flash, cx);
    }
    this.loadMissing(cx);
    cx.notify();
  }

  // Status found no one signed in: said, and the cache's rows go if their
  // account signed out. (A machine that didn't answer isn't a sign-out:
  // what's shown stays, marked.)
  //
  // Said only over nothing or its own last word, never over another error
  // (a Files tab change said not known): the 60 s re-ask would replace it.
  statusFailed(e) {
    const said = e instanceof DevError ? e.message : `Not signed in to GitHub on any machine: ${e?.message ?? e}. Run gh auth login on one.`;
    if (!this.err || this.err === this.statusErr) this.err = said;
    this.statusErr = said;
    // Forgotten once per sign-out, said as one (settle): the 60 s re-ask
    // finds the same sign-out each time until status finds someone, and
    // who stays, so confirmWho still wipes the files if that's someone else.
    if (!(e instanceof DevError) && e?.cachedSignedOut && !this.forgotSignOut) {
      this.forgotSignOut = true;
      this.forget(true);
    }
  }

  // One request where gh is signed in; `opts` go to exec (see ask), but
  // `why` it's asked (reads.js Why: "asked", "list", "auto") decides whether
  // a failure may look for GitHub again, as the screen is when it fails.
  /** @param {{ timeout?: number, why?: import("./reads.js").Why }} [opts] */
  async gh(req, opts = {}) {
    const { why = "list", ...execOpts } = opts;
    if (this.demo) return ask({ ...req, demo: true }, null, execOpts);
    return askSignedIn({
      ask: () => ask(req, this.on || null, execOpts),
      find: () => this.findGitHub(),
      chosen: () => this.on != null && Boolean(this.login),
      // The machine went away, or herdr-github couldn't be fetched there:
      // look again. Not for GitHub's answer, a slow one, or a dev build's.
      settled: (e) => e instanceof AppError || e instanceof TimedOut || e instanceof DevError,
      look: () => this.mayLook(why),
    });
  }

  // Whether a read made for `why` may look for GitHub now (reads.js).
  /** @param {import("./reads.js").Why} why */
  mayLook(why) {
    return mayLook(why, this.screen === "pr");
  }

  // A change to GitHub, sent once (mutation.js): never asked again, here or
  // on another machine. First, who it goes as is settled (mutation.js
  // settleWho): status this opening, not the cache's, waited for when a
  // search is out, and still the who it was `made` under (this.gen when the
  // action started), else nothing is sent. Polls wait on this.gate while one
  // is out.
  /**
   * @param {number} made
   * @returns {Promise<import("./mutation.js").Outcome>}
   */
  async mutate(req, made) {
    let machine = null;
    const body = JSON.stringify(this.demo ? { ...req, demo: true } : req);
    this.gate.begin();
    try {
      return await sendOnce({
        who: this.demo ? undefined : {
          finding: () => this.finding ?? null,
          live: () => Boolean(this.who) && this.on != null && Boolean(this.login),
          find: () => this.findGitHub(),
          gen: () => this.gen,
          made,
        },
        prepare: () => binary((machine = this.demo ? null : this.on || null)),
        run: (bin) => exec("sh", ["-c", 'exec "$0" app "$1"', bin, body], { timeout: MUTATION_TIMEOUT, on: machine }),
      });
    } finally {
      this.gate.end();
    }
  }

  // Everything at once: who is signed in (status), the space's repo, and,
  // when the cache says which machine answered last, the lists there.
  async start(cx) {
    this.err = "";
    if (this.demo) {
      this.login = "sam";
      await this.lookForRepo(cx);
      return this.loadAll(cx);
    }
    const status = this.findGitHub();
    const repo = this.lookForRepo(cx);
    if (this.cache.who) this.loadAll(cx);
    try {
      await status;
      this.loadMissing(cx);
    } catch (e) {
      this.statusFailed(e);
    }
    await repo;
    cx.notify();
  }

  // The space the popup opened over, and its folder: where its repo is looked
  // for, and the key its repo is remembered by (machine and folder).
  openedSpace() {
    if (this.space === undefined) {
      const s = spaces().find((s) => s.active);
      const folder = (s && place(s)) || null;
      this.space = folder ? { machine: s.machine ?? null, folder, key: `${s.machine ?? ""}:${folder}` } : null;
    }
    return this.space;
  }

  // The repo tab's repo: the shown space's, from its remotes. { kind:
  // "found", spec } | { kind: "none" }: no GitHub remote there | { kind:
  // "failed" }: the machine didn't answer.
  async findRepo() {
    const sp = this.openedSpace();
    if (!sp) return { kind: "none" };
    const r = await exec("git", ["-C", sp.folder, "remote", "-v"], { on: sp.machine }).catch(() => null);
    if (!r) return { kind: "failed" };
    if (r.code !== 0) return { kind: "none" };
    const remotes = new Map(r.stdout.split("\n").map((l) => l.split(/\s+/)).filter((p) => p.length >= 2).map(([name, url]) => [name, url]));
    for (const name of ["upstream", "origin", ...remotes.keys()]) {
      const repo = remotes.has(name) && parseRemote(remotes.get(name));
      if (repo) return { kind: "found", spec: `${repo.host}/${repo.owner}/${repo.name}` };
    }
    return { kind: "none" };
  }

  // What the space's remotes say, against the repo remembered for it: the
  // same, nothing changes; another, it's shown and loaded instead; none, the
  // tab clears; no answer, the remembered one stays.
  async lookForRepo(cx) {
    if (this.demo) {
      this.repo ??= DEMO_REPO;
      return;
    }
    const found = await this.findRepo();
    const sp = this.openedSpace();
    const { spec, keep } = resolveRepo(sp ? this.cache.spaces[sp.key] : null, found);
    if (keep) this.keepSpace(keep);
    if (spec === (this.repoSpec() || null)) return;
    this.repo = spec ? repoOfSpec(spec) : null;
    this.lists.repo = null;
    this.load("repo", cx);
    cx.notify();
  }

  // The repo remembered for the space the popup opened over.
  keepSpace(entry) {
    const sp = this.openedSpace();
    if (!sp) return;
    const e = { ...entry, saved: Date.now() };
    this.cache.spaces[sp.key] = e;
    this.persist("lists", { spaces: { [sp.key]: e } });
  }

  repoSpec() {
    return this.repo ? `${this.repo.host}/${this.repo.owner}/${this.repo.name}` : "";
  }

  // ── lists ──────────────────────────────────────────────────────────────

  /** @param {import("./reads.js").Why} [why] */
  loadAll(cx, why = "list") {
    for (const t of TABS) this.load(t.id, cx, false, why);
  }

  // The tabs with no live answer and none on its way.
  loadMissing(cx) {
    for (const t of TABS) {
      const l = this.lists[t.id];
      if (!l?.loading && (!l?.loaded || l.cached || l.error)) this.load(t.id, cx);
    }
  }

  // A tab's list, made empty if it has none. The repo tab's is for one repo
  // (`spec`): another repo gets another list.
  list(tab) {
    return (this.lists[tab] ??= { prs: [], next: "", loaded: false, spec: tab === "repo" ? this.repoSpec() : "" });
  }

  // The lists as they were last time, shown at once on opening while fresh
  // ones are asked for, on every tab: the repo tab's from the repo last
  // found or picked for this space. Never the demo's.
  async readCache(cx) {
    if (this.demo) return;
    this.cache = await this.store.read("lists");
    const who = this.cache.who;
    if (who) {
      this.on ??= who.machine;
      this.login ||= who.hosts[0].login;
    }
    for (const t of ["mine", "review"]) seed(this.list(t), this.cache.lists[t]);
    const sp = this.openedSpace();
    const kept = sp && this.cache.spaces[sp.key];
    if (kept?.repo && !this.repo) {
      this.repo = repoOfSpec(kept.repo);
      seed(this.list("repo"), this.cache.repos[kept.repo]);
    }
    cx.notify();
  }

  // A patch for a cache file, written once status has said who it's for,
  // and only if who hasn't changed since it was made.
  persist(kind, patch) {
    if (this.demo) return;
    const gen = this.gen;
    this.confirmed.then(() => {
      if (gen === this.gen && this.who) this.store.write(kind, { ...patch, who: this.who });
    });
  }

  // `why` (reads.js): the lists' own, unless a change owes it ("auto").
  /** @param {import("./reads.js").Why} [why] */
  load(tab, cx, more = false, why = "list") {
    if (tab === "repo" && !more && !this.lists.repo?.loaded) seed(this.list("repo"), this.cache.repos[this.repoSpec()]);
    const l = this.list(tab);
    if (l.loading || (more && !l.next)) return;
    if (tab === "repo" && !this.repo) {
      l.loaded = true;
      return;
    }
    l.loading = true;
    cx.notify();
    // The repo it's for, and who it's asked as, are what they are now: an
    // answer that comes after either changed is kept as theirs, or dropped.
    const spec = l.spec;
    const gen = this.gen;
    const early = !this.who;
    const at = this.stamp();
    cx.spawn(async (cx) => {
      const req = { op: "list", tab, repo: spec, cursor: more ? l.next : "" };
      let res = null;
      let err = null;
      try {
        res = await this.gh(req, { why }).catch(async (e) => {
          // Asked on the cache's machine before status answered, and it's
          // signed out there: ask again wherever status finds GitHub. Only
          // for a read that may look (not while a PR is showing).
          if (!early || !e?.signedOut || this.demo || !this.mayLook(why)) throw e;
          await this.findGitHub();
          return this.gh(req, { why });
        });
      } catch (e) {
        err = e;
      }
      l.loading = false;
      if (gen !== this.gen) {
        this.loadMissing(cx);
        return cx.notify();
      }
      if (err) l.error = err?.signedOut ? `Not signed in to ${err.signedOut === true ? "GitHub" : err.signedOut}: run gh auth login` : String(err?.message ?? err);
      else {
        l.prs = more ? [...l.prs, ...res.prs] : res.prs;
        l.next = res.next;
        l.warning = res.warning ?? "";
        l.error = "";
        // A next page doesn't make the first one fresh.
        if (!more) l.cached = false;
        if (!more) this.persist("lists", listPatch(null, tab, spec, l, at));
      }
      l.loaded = true;
      cx.notify();
    });
  }

  reload(cx) {
    if (this.screen === "pr") {
      if (this.prTab === "files") this.files?.reload(cx);
      return this.loadDetail(cx, "asked");
    }
    this.loadAll(cx);
  }

  step(d, cx) {
    const i = TABS.findIndex((t) => t.id === this.tab);
    this.tab = TABS[(i + d + TABS.length) % TABS.length].id;
    localStorage.setItem("tab", this.tab);
    this.at = 0;
    this.picking = false;
    cx.notify();
  }

  matches(pr) {
    const hay = [`#${pr.number}`, pr.title, pr.repo, pr.author, pr.head, ...pr.labels.map((l) => l.name), ...this.agentsOf(pr).map((a) => a.name)]
      .join(" ").toLowerCase();
    return this.filter.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
  }

  pickingRepo() {
    return this.tab === "repo" && (this.picking || !this.repo);
  }

  shownList() {
    if (this.pickingRepo()) return [];
    return (this.lists[this.tab]?.prs ?? []).filter((pr) => this.matches(pr));
  }

  enter(cx) {
    if (this.pickingRepo()) return this.pickRepo(this.shownRepos()[this.at], cx);
    const pr = this.shown?.[this.at];
    if (!pr) return;
    // The user leaves the list: what was held on it has been seen.
    this.notices = [];
    this.openPR(pr, cx);
  }

  // ── the repo tab's repos ───────────────────────────────────────────────

  showRepos(cx) {
    this.picking = true;
    this.at = 0;
    if (!this.repos) {
      this.repos = { list: [], loading: true };
      cx.spawn(async (cx) => {
        try {
          this.repos.list = (await this.gh({ op: "repos" })).repos;
        } catch (e) {
          this.repos.error = String(e?.message ?? e);
        }
        this.repos.loading = false;
        cx.notify();
      });
    }
    cx.notify();
  }

  shownRepos() {
    const f = this.filter.toLowerCase();
    return (this.repos?.list ?? []).filter((r) => !f || r.repo.toLowerCase().includes(f));
  }

  pickRepo(r, cx) {
    if (!r) return;
    const [owner, name] = r.repo.split("/");
    this.repo = { host: r.host, owner, name };
    // Remembered for this space until its remote changes.
    if (!this.demo) this.keepSpace(pickedRepo(this.cache.spaces[this.openedSpace()?.key], this.repoSpec()));
    this.picking = false;
    this.at = 0;
    this.input.set_value("");
    this.filter = "";
    this.lists.repo = null;
    this.load("repo", cx);
  }

  // ── a pull request's screen ────────────────────────────────────────────

  // `keyboard`: take it (not when a pane opens on its PR by itself).
  openPR(pr, cx, direct = false, keyboard = true) {
    this.screen = "pr";
    this.cur = pr;
    this.detail = null;
    this.detailInfo = null;
    this.prTab = "overview";
    this.menu = this.parked = null;
    this.checkAt = 0;
    this.files = new FilesView(this, this.filesUI);
    this.err = this.flash = "";
    this.direct = direct;
    this.loadDetail(cx, "asked");
    this.showCachedDetail(pr, cx);
    this.loadSessions(cx);
    if (keyboard) cx.timer.after(30, () => this.keys.focus());
    cx.notify();
  }

  // The open PR's detail. `why` (reads.js): "asked" when a person opened the
  // PR or pressed r; "auto" when it's read again after a change or after
  // who changed, which never looks for GitHub.
  /** @param {import("./reads.js").Why} why */
  loadDetail(cx, why) {
    const pr = this.cur;
    const at = this.stamp();
    const gen = this.gen;
    const early = !this.who;
    cx.spawn(async (cx) => {
      try {
        const d = await this.gh({ op: "detail", pr: prID(pr) }, { why });
        // Asked as an account that's since changed: settle asks again.
        if (gen !== this.gen) return;
        this.keepDetail(pr.key, d, at);
        if (!this.showDetail(pr.key, d, { at, cached: false, gen })) return;
        this.cur = { ...pr, ...d };
        this.replaceRow(d);
      } catch (e) {
        if (gen !== this.gen || this.screen !== "pr" || this.cur?.key !== pr.key) return;
        // Asked on the cache's machine before status answered, and it's
        // signed out there: once status finds GitHub, ask again (as load).
        // Only for a read that may look.
        if (early && e?.signedOut && !this.demo && this.mayLook(why)) {
          const found = await this.findGitHub().then(() => true, () => false);
          if (found && gen === this.gen && this.screen === "pr" && this.cur?.key === pr.key) return this.loadDetail(cx, why);
        }
        this.err = String(e?.message ?? e);
        // A cached Overview stays, marked with why and how old; Reload tries again.
        if (this.detailInfo?.cached) this.detailInfo.error = this.err;
      }
      cx.notify();
    });
  }

  // `d`, as the detail of the PR open (`key`), if it may replace what's
  // shown (cache.js takesOver): whether it did. Only the detail and what's
  // known about it change, never the tab, the chosen check or the scroll.
  // `info.gen`: who it was read as (the request's gen), so nothing acts on
  // it once who has changed (canAct).
  showDetail(key, d, info) {
    if (this.screen !== "pr" || this.cur?.key !== key || !takesOver(this.detailInfo, info)) return false;
    this.detail = d;
    this.detailInfo = { at: info.at, cached: info.cached, error: "", gen: info.gen };
    return true;
  }

  // The Overview kept from last time (or warmed), shown at once while the
  // fresh one is asked for. Only if it's the shown account's.
  showCachedDetail(pr, cx) {
    if (this.demo) return;
    const gen = this.gen;
    cx.spawn(async (cx) => {
      const doc = await this.store.read("details");
      const e = doc.details[pr.key];
      if (!e?.d || gen !== this.gen || !sameWho(doc.who, this.cachedWho())) return;
      if (this.showDetail(pr.key, e.d, { at: e.saved, cached: true, gen })) cx.notify();
    });
  }

  keepDetail(key, d, at) {
    this.persist("details", { details: { [key]: { d, saved: at } } });
  }

  // An Overview from the cache, gone with the account it was from.
  forgetDetail() {
    if (!this.detailInfo?.cached) return;
    this.detail = null;
    this.detailInfo = null;
  }

  // Whether the PR shown may be acted on: never from a cached Overview (its
  // fields may be stale, and choices are built from them). Says why not.
  mayAct(cx) {
    if (canAct(this.detail && { d: this.detail, ...this.detailInfo }, this.gen)) return true;
    this.say(this.detail ? "Refreshing…" : "Still loading…", cx);
    return false;
  }

  // Every 200 ms: once the cursor has rested 400 ms on a row whose detail
  // isn't cached from the last 2 minutes, fetch it into the cache, one at a
  // time. It touches the screen only as a cached Overview (showDetail), and
  // never a list row.
  warmTick(cx) {
    if (this.demo || checking() || this.screen !== "list" || this.warming || !this.who) return;
    const pr = this.shown?.[this.at];
    if (this.rest?.key !== pr?.key) {
      this.rest = pr ? { key: pr.key, since: Date.now(), done: false } : null;
      return;
    }
    if (!this.rest || this.rest.done || Date.now() - this.rest.since < 400) return;
    this.rest.done = true;
    this.warming = true;
    const gen = this.gen;
    cx.spawn(async (cx) => {
      try {
        const doc = await this.store.read("details");
        const e = doc.details[pr.key];
        if (e && Date.now() - e.saved < 120000 && sameWho(doc.who, this.who)) return;
        const at = this.stamp();
        const d = await this.gh({ op: "detail", pr: prID(pr) });
        if (gen !== this.gen) return;
        this.keepDetail(pr.key, d, at);
        if (this.showDetail(pr.key, d, { at, cached: true, gen })) cx.notify();
      } catch {
        // Warming is a convenience: opening the PR asks again.
      } finally {
        this.warming = false;
      }
    });
  }

  // A fresher copy of a PR in every list it's in.
  replaceRow(d) {
    for (const l of Object.values(this.lists)) {
      const i = l?.prs.findIndex((p) => p.key === d.key) ?? -1;
      if (i >= 0) l.prs[i] = { ...l.prs[i], ...d };
    }
  }

  back(cx) {
    // A pane on its PR stays on it.
    if (this.home) return;
    // The user leaves the PR: what was held on it has been seen.
    this.notices = [];
    if (this.direct && this.backTo) {
      this.dismiss();
      return openOverlay({ mod: this.backTo.mod, kind: "dialog", width: 0.8, height: 0.8, props: this.backTo.props ?? {} });
    }
    if (this.direct && this.from === "recap") {
      this.dismiss();
      if (this.demo) return openOverlay({ mod: "recap", kind: "dialog", width: 0.8, height: 0.8, props: { demo: true } });
      return run("mod.open", { name: "recap" });
    }
    this.direct = false;
    this.toList(cx);
  }

  // The list again, on the row of the PR that was open.
  toList(cx) {
    const key = this.cur?.key;
    this.screen = "list";
    this.menu = this.parked = null;
    this.err = this.flash = "";
    const i = this.shownList().findIndex((p) => p.key === key);
    if (i >= 0) this.at = i;
    cx.timer.after(30, () => this.input.focus());
    cx.notify();
  }

  // A key that can come both ways, bound in keys.json (a command) and to
  // on_key_down: once per press, so one escape never closes a menu and
  // leaves the screen too. Presses closer together than this are one.
  once(k) {
    const now = Date.now();
    if (this.pressed?.k === k && now - this.pressed.at < 80) return false;
    this.pressed = { k, at: now };
    return true;
  }

  escape(cx) {
    if (!this.once("escape")) return;
    if (this.menu) {
      this.menu = null;
      return cx.notify();
    }
    // The Files tab first (its filter, when it has one), then back.
    if (this.screen === "pr" && this.prTab === "files" && this.files?.escape(cx)) return cx.notify();
    if (this.screen === "pr") return this.back(cx);
    if (this.picking && this.repo) {
      this.picking = false;
      return cx.notify();
    }
    this.dismiss();
  }

  // The popup is going (closed, or the app quitting): drafts typed on the
  // Files tab are written now, and onto disk before the 250 ms run out.
  async close() {
    this.files?.close();
    await localStorage.flush();
  }

  // A pane has nothing to close: it goes with its pane's own close button.
  dismiss() {
    if (this.pane) return;
    this.closing = true;
    closeOverlay(props().overlay);
  }

  // ⌘G or ⌘L on this view (modkeys.js): its own key closes it, Linear's
  // goes back to the issue it came from, if it came from one.
  modKeyPressed(pressed) {
    // In a pane, each key does what it does anywhere: ⌘G the popup.
    if (this.pane) return run("mod.open", { name: pressed });
    const k = modKey("github", pressed, this.backTo);
    if (k.close) this.dismiss();
    if (k.open) openOverlay({ mod: k.open.mod, kind: "dialog", width: 0.8, height: 0.8, props: k.open.props ?? {} });
    if (k.toggle) run("mod.open", { name: k.toggle });
  }

  open(url, cx) {
    if (!url) return;
    if (this.demo) return this.say(`Demo: would open ${url}`, cx);
    cx.open_url(url);
  }

  copy(url, cx) {
    if (!url) return;
    cx.write_to_clipboard(url);
    this.say(`Copied ${url}`, cx);
  }

  // A menu, on Overview: shown at once there; one that comes while another
  // tab is shown (after a merge, a worktree's question) waits for Overview.
  //
  // A menu nobody just asked for (it comes when GitHub or a machine
  // answers) lands while the person is pressing other keys: 1 2 3 for tabs,
  // a second enter. So it's `noDigits` (digits don't choose: confirm menus
  // are the same) and opens on its last item, the one that does nothing.
  // Choosing anything else takes ↑/↓ and enter, pressed on purpose.
  showMenu(m, cx) {
    if (this.screen === "pr" && this.prTab !== "overview") {
      this.parked = m;
      this.say(`${m.title} Press 1 to answer.`, cx);
      return;
    }
    this.menu = m;
    cx.notify();
  }

  // Shows a tab of the PR screen. Any menu closes (one parked shows on
  // Overview); the Files tab is told, to load what it shows.
  setPrTab(id, cx) {
    if (!PR_TABS.some((t) => t.id === id)) return;
    this.menu = null;
    this.prTab = id;
    if (id === "overview" && this.parked) {
      // A parked menu is one nobody asked for, so it's `noDigits`: the 1
      // that shows it, pressed again or held, chooses nothing.
      this.menu = this.parked;
      this.parked = null;
      this.flash = "";
    }
    if (id === "files") this.files?.shown(cx);
    cx.notify();
  }

  say(text, cx, isErr = false) {
    this.flash = isErr ? "" : text;
    this.err = isErr ? text : "";
    cx.notify();
  }

  // Said and kept (sent.js noteLines): what `say` says next shows under it.
  // It goes when the user dismisses it, or leaves the screen (back, enter).
  hold(text, cx) {
    if (!this.notices.includes(text)) this.notices.push(text);
    cx.notify();
  }

  // Changes the PR on GitHub, then reads it (and its lists) again. One
  // change to a PR at a time: a second d sent before the first answers
  // reads the draft state the first is changing.
  act(what, label, cx, after) {
    if (!this.mayAct(cx)) return;
    const pr = this.cur;
    if (this.acting.has(pr.key)) return this.say(`#${pr.number} is still changing: one change at a time.`, cx);
    // Built from the detail shown: it goes as the account that was read as,
    // or not at all (mutation.js settleWho).
    const made = this.detailInfo.gen;
    this.acting.add(pr.key);
    this.busy = label;
    this.menu = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.mutate({ op: "act", ...what, pr: prID(pr) }, made);
      const ok = r.kind === "ok";
      if (ok) this.say(r.answer.note ?? "Done", cx);
      else if (r.kind === "refused") this.say(r.error, cx, true);
      // Not known whether it went: held, so the reads below, failing, can't
      // say over it.
      else this.hold(`No answer about #${pr.number}. Check that PR before trying again.`, cx);
      this.acting.delete(pr.key);
      this.busy = "";
      // What follows (a merge's cleanup) is about this PR: only while it's
      // still the one shown, never another PR's or the list's.
      if (ok && after && this.screen === "pr" && this.cur?.key === pr.key) after(pr, cx);
      // Read again because of the change, not because anyone asked: a
      // dropped exec here never looks for GitHub (reads.js), so it can't
      // change who and take the user off the PR.
      this.loadDetail(cx, "auto");
      this.loadAll(cx, "auto");
      cx.notify();
    });
  }

  toggleDraft(cx) {
    if (!this.mayAct(cx)) return;
    const d = this.detail;
    if (d.state !== "OPEN") return this.say(`#${d.number} is already ${d.state.toLowerCase()}.`, cx, true);
    this.act({ do: d.draft ? "ready" : "draft" }, d.draft ? "Marking it ready for review…" : "Making it a draft…", cx);
  }

  // The merge menu: herdr-github's choices; a confirmation for those that ask.
  mergeMenu(cx) {
    if (!this.mayAct(cx)) return;
    const d = this.detail;
    if (d.mergeWhy) return this.say(d.mergeWhy.replace("mark it ready for review", "click Ready for review first"), cx, true);
    const items = d.merge.map((c) => ({
      label: c.label,
      run: (cx) => {
        const go = (cx) => this.act({ do: c.do, method: c.method }, `${c.label}…`, cx, c.do === "merge" ? (pr, cx) => this.cleanupMenu(pr, cx) : null);
        if (!c.confirm) return go(cx);
        this.showMenu({ title: c.confirm, items: [{ label: c.yes, run: go }, { label: "Cancel", run: () => {} }], at: 1, noDigits: true }, cx);
      },
    }));
    items.push({ label: "Cancel", run: () => {} });
    this.showMenu({ title: d.mergeTitle, items, at: 0 }, cx);
  }

  // After a merge of `pr` (the PR shown): delete its branch on GitHub,
  // remove its worktree.
  cleanupMenu(pr, cx) {
    if (!this.mayAct(cx)) return;
    const d = this.detail;
    const tree = this.treeOf(pr);
    const canDelete = d?.cleanup?.deleteBranch;
    if (!d || (!canDelete && !tree)) return;
    const made = this.detailInfo.gen;
    const clean = (branch, wt) => (cx) => {
      this.busy = "Cleaning up…";
      cx.notify();
      cx.spawn(async (cx) => {
        const done = [];
        const failed = [];
        if (branch) {
          const r = await this.mutate({ op: "act", do: "delete-branch", pr: prID(pr) }, made);
          if (r.kind === "ok") done.push("branch deleted");
          else if (r.kind === "refused") failed.push(`branch not deleted: ${r.error}`);
          else failed.push("no answer about the branch: check the PR before trying again");
        }
        if (wt) {
          try {
            if (!this.demo) {
              // Terminals first: a shell sitting in the folder keeps it busy.
              const s = this.spaceAt(tree.path, tree.machine);
              if (s) run("space.close", { id: s.id, confirmed: true });
              await ask({ op: "unworktree", path: tree.path }, tree.machine);
            }
            delete this.trees[pr.key];
            if (!this.demo) localStorage.setItem("trees", JSON.stringify(this.trees));
            done.push("worktree removed");
          } catch (e) {
            failed.push(`worktree kept: ${e?.message ?? e}`);
          }
        }
        this.busy = "";
        this.say([...done, ...failed].join("; "), cx, failed.length > 0);
      });
    };
    const items = [];
    if (canDelete && tree) items.push({ label: "Delete the branch and remove the worktree", run: clean(true, true) });
    if (canDelete) items.push({ label: `Delete the branch ${d.head} on GitHub`, run: clean(true, false) });
    if (tree) items.push({ label: "Remove the worktree (and close its space)", run: clean(false, true) });
    items.push({ label: "Leave everything", run: () => {} });
    this.showMenu({ title: `Merged #${d.number}. Clean up?`, items, at: items.length - 1, noDigits: true }, cx);
  }

  // ── worktrees ──────────────────────────────────────────────────────────

  // The worktree a PR is known to have: one made from here, or a space on
  // its branch in a worktree.
  treeOf(pr) {
    if (!pr) return null;
    const known = this.trees[pr.key];
    if (known) return known;
    if (this.demo) return null;
    for (const s of spaces()) {
      if (pr.branch && s.branch === pr.branch && /\/\.herdr\/worktrees\//.test(s.folder ?? "")) return { path: s.folder, machine: s.machine ?? null };
    }
    return null;
  }

  spaceAt(path, machine) {
    const inside = (p) => p === path || p?.startsWith(path + "/");
    return spaces().find((s) => (s.machine ?? null) === (machine ?? null) && inside(place(s)));
  }

  // The machines to look for a checkout on, the shown space's first, each
  // with the folders of its spaces.
  checkoutMachines() {
    const all = spaces();
    const active = all.find((s) => s.active);
    const order = [active?.machine ?? null, ...all.map((s) => s.machine ?? null), this.on || null];
    const out = [];
    for (const m of order) {
      if (out.some((o) => o.machine === m)) continue;
      out.push({ machine: m, dirs: [...new Set(all.filter((s) => (s.machine ?? null) === m).flatMap((s) => [place(s), s.folder]).filter(Boolean))] });
    }
    return out;
  }

  // Opens the PR's worktree in a space, made if there's none; start: with an
  // agent in it, asked to look at the PR (only a new one: an existing one's
  // agent may be busy). `pr`: the PR it's for, the one shown when asked.
  worktree(cx, start, clone = null, pr = this.cur) {
    if (!pr) return;
    this.busy = clone ? `Cloning ${pr.repo}…` : start ? "Starting…" : "Opening its worktree…";
    this.menu = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (this.demo) {
          const res = await this.gh({ op: "worktree", pr: prID(pr) });
          this.trees[pr.key] = { path: res.path, machine: "build-1" };
          this.busy = "";
          return this.say(`${res.note}${start ? ", then start an agent on it" : ""}`, cx);
        }
        let res = null;
        let where = null;
        let missing = null;
        for (const c of clone ? [clone] : this.checkoutMachines()) {
          try {
            res = await job({ op: "worktree", pr: prID(pr), dirs: c.dirs, clone: Boolean(clone) }, c.machine);
            where = c;
            break;
          } catch (e) {
            if (!e?.noCheckout) throw e;
            missing ??= { ...e.noCheckout, machine: c.machine, dirs: c.dirs };
          }
        }
        this.busy = "";
        if (!res) {
          // A question about this PR: only while it's still the one shown,
          // never on another PR's screen or the list (as a merge's cleanup).
          if (this.screen !== "pr" || this.cur?.key !== pr.key) return;
          return this.showMenu({
            title: `No checkout of ${missing.repo} on any machine with spaces.`,
            items: [
              { label: `Clone it into ${missing.dest}${missing.machine ? ` on ${missing.machine}` : ""}`, run: (cx) => this.worktree(cx, start, missing, pr) },
              { label: "Cancel", run: () => {} },
            ],
            at: 1,
            noDigits: true,
          }, cx);
        }
        this.trees[pr.key] = { path: res.path, machine: where.machine };
        localStorage.setItem("trees", JSON.stringify(this.trees));
        const s = this.spaceAt(res.path, where.machine);
        if (s) {
          run("space.select", { id: s.id });
          if (start) return this.say(`#${pr.number}'s worktree already had a space, so no prompt was sent: its agent may be busy.`, cx);
          return this.dismiss();
        }
        const spec = { folder: res.path };
        if (where.machine) spec.machine = where.machine;
        if (start) {
          const known = await knownAgents({ on: where.machine }).catch(() => []);
          const agent = known.find((a) => a.installed && a.key === "claude") ?? known.find((a) => a.installed);
          if (!agent) return this.say("Worktree made, but no agent is installed there to start.", cx, true);
          spec.argv = agent.run;
          if (res.created) spec.task = res.prompt;
        }
        run("space.new", spec);
        this.dismiss();
      } catch (e) {
        this.busy = "";
        this.say(String(e?.message ?? e), cx, true);
      }
    });
  }

  // ── its agents ─────────────────────────────────────────────────────────

  // What Claude's transcripts say about PRs, on each machine with agents.
  loadSessions(cx) {
    if (this.demo || (this.sessionsAt && Date.now() - this.sessionsAt < 30000)) return;
    this.sessionsAt = Date.now();
    const ms = new Set([null, ...agents().map((a) => machineOf(a.address))]);
    for (const m of ms) {
      cx.spawn(async (cx) => {
        try {
          const res = await ask({ op: "sessions" }, m);
          for (const [k, list] of Object.entries(res.prs)) {
            this.sessions[k] = [...(this.sessions[k] ?? []).filter((s) => s.machine !== m), ...list.map((s) => ({ ...s, machine: m }))];
          }
          cx.notify();
        } catch {}
      });
    }
  }

  // A PR's agents: the Claude sessions that opened or worked on it (in a
  // pane, or to resume), and those in a pane on its branch.
  agentsOf(pr) {
    if (this.demo) return demoAgents(pr.key, Date.now());
    const out = [];
    const ps = new Map(panes().map((p) => [p.pane, p]));
    const live = agents();
    for (const s of this.sessions[pr.key] ?? []) {
      const a = live.find((a) => machineOf(a.address) === s.machine && ps.get(a.pane)?.cwd === s.cwd);
      if (a && out.some((o) => o.address === a.address)) continue;
      if (a) out.push({ name: a.title || a.tab_name, status: a.status, machine: s.machine, part: s.part, address: a.address });
      else out.push({ name: s.title || `Claude session ${s.session.slice(0, 8)}`, status: null, machine: s.machine, part: s.part, resume: s });
    }
    for (const a of live) {
      if (out.some((o) => o.address === a.address)) continue;
      const p = ps.get(a.pane);
      if (pr.branch && p?.branch === pr.branch) out.push({ name: a.title || a.tab_name, status: a.status, machine: machineOf(a.address), part: "on its branch", address: a.address });
    }
    return out;
  }

  goToAgent(a, cx) {
    if (this.demo) return this.say(`Demo: would go to ${a.name}`, cx);
    this.dismiss();
    if (a.address) return run("agent.focus", { terminal: a.address });
    // A session with no pane: resumed where it ran.
    const spec = { folder: a.resume.cwd, argv: ["claude", "--resume", a.resume.session] };
    if (a.machine) spec.machine = a.machine;
    run("space.new", spec);
  }

  // Its Linear issue, on its screen in the Linear mod; esc there comes back
  // to this PR.
  openIssue(key, cx) {
    if (!key) return;
    if (!this.linear) return this.say(`${key}: herdr-linear's mod opens it here, when it's installed.`, cx);
    const pr = this.cur;
    this.dismiss();
    openOverlay({ mod: "linear", kind: "dialog", width: 0.8, height: 0.8, props: {
      issue: { key }, back: "github", demo: this.demo || undefined,
      backTo: { mod: "github", label: `#${pr.number}`, props: { pr: { host: pr.host, repo: pr.repo, number: pr.number }, demo: this.demo || undefined, backTo: this.backTo ?? undefined, back: this.from ?? undefined } },
    } });
  }

  // ── keys ───────────────────────────────────────────────────────────────

  // A menu's keys. A held key moves the choice but never makes it: its
  // repeats come faster than anyone reads what they'd choose. A menu nobody
  // asked for (`noDigits`) opens on the item that does nothing, at its end:
  // its arrows stop there rather than wrap round to the first, which deletes.
  menuKey(k, cx, held = false) {
    const m = this.menu;
    const n = m.items.length;
    const move = (d) => (m.noDigits ? Math.max(0, Math.min(n - 1, m.at + d)) : (m.at + d + n) % n);
    if (k === "down") m.at = move(1);
    else if (k === "up") m.at = move(-1);
    else if (held && k === "enter") return true;
    else if (k === "enter") this.choose(m.items[m.at], cx);
    else return false;
    return true;
  }

  choose(item, cx) {
    this.menu = null;
    item.run(cx);
    cx.notify();
  }

  // A key pressed in the popup. While the Files tab's filter has the
  // keyboard the key is the filter's: it isn't stopped (so it types), and
  // only the Files view sees it (enter, ↑ ↓); escape still leaves the filter.
  // A held escape does nothing: its repeats would close the menu, the PR
  // and then the popup.
  keyDown(e, cx) {
    const k = e.keystroke;
    if (k === "escape") {
      if (!e.is_held) this.escape(cx);
    } else if (k === "cmd-r") {
      // Reload, from anywhere but a question the Files tab is asking.
      if (!e.is_held && !(this.screen === "pr" && this.prTab === "files" && this.files?.modal())) this.reload(cx);
    } else if (this.filesTyping()) {
      this.files.typingKey(k, cx, Boolean(e.is_held));
      return cx.notify();
    } else if (!this.press(k, cx, Boolean(e.is_held))) return;
    cx.stop_propagation();
    cx.notify();
  }

  filesTyping() {
    return this.screen === "pr" && this.prTab === "files" && Boolean(this.files?.typing);
  }

  // One key, from on_key_down (`held` when it's a repeat) or a command
  // (tab, shift-tab): whether it was this screen's.
  press(k, cx, held = false) {
    if ((k === "tab" || k === "shift-tab") && !this.once(k)) return true;
    if (this.screen === "pr" && this.cur) return this.prKey(k, cx, held);
    if (this.menu) return this.menuKey(k, cx, held);
    if (k === "tab" || k === "shift-tab") {
      this.step(k === "tab" ? 1 : -1, cx);
      return true;
    }
    return this.listKey(k, cx);
  }

  // A key on the PR screen, by its tab (prkeys.js has the rules). The Files
  // tab's view has every key first; what it declines never reaches a menu
  // or the PR's actions.
  prKey(k, cx, held) {
    if (this.prTab === "files" && this.files?.key(k, cx, held)) return true;
    switch (prRoute(k, this.prTab, Boolean(this.menu), held)) {
      case "menu":
        return this.menuKey(k, cx, held);
      case "tab":
        this.setPrTab(tabFor(k, this.prTab), cx);
        return true;
      case "reload":
        this.reload(cx);
        return true;
      case "checks":
        return this.checksKey(k, cx);
      case "ignore":
        return true;
      default:
        return false;
    }
  }

  checksKey(k, cx) {
    const cs = this.shownChecks();
    if (!cs.length) return true;
    if (k === "enter") {
      const c = cs[this.checkAt];
      if (c?.url) this.open(c.url, cx);
      else this.say(`${c?.name ?? "That check"} has no run to open.`, cx);
      return true;
    }
    const d = k === "down" ? 1 : -1;
    this.checkAt = Math.max(0, Math.min(cs.length - 1, this.checkAt + d));
    this.checkScroll.scroll_to_item(this.checkAt);
    return true;
  }

  // What Open on GitHub opens and Copy link copies: the PR, its checks, its
  // files on GitHub.
  tabLink() {
    const url = this.cur?.url;
    if (!url) return "";
    if (this.prTab === "checks") return `${url}/checks`;
    if (this.prTab === "files") return this.files?.link() ?? `${url}/files`;
    return url;
  }

  listKey(k, cx) {
    const n = this.pickingRepo() ? this.shownRepos().length : this.shown?.length ?? 0;
    if (k === "down" && n) (this.at = Math.min(n - 1, this.at + 1)), this.follow();
    else if (k === "up" && n) (this.at = Math.max(0, this.at - 1)), this.follow();
    else if (k === "pagedown" && n) (this.at = Math.min(n - 1, this.at + 6)), this.follow();
    else if (k === "pageup" && n) (this.at = Math.max(0, this.at - 6)), this.follow();
    else if (k === "right" && !this.filter) this.step(1, cx);
    else if (k === "left" && !this.filter) this.step(-1, cx);
    else return false;
    const l = this.lists[this.tab];
    if (!this.pickingRepo() && l?.next && this.at >= n - 4) this.load(this.tab, cx, true);
    return true;
  }

  // ── drawing ────────────────────────────────────────────────────────────

  // A PR's card in a list: its icon, title, number, repo and when; then its
  // branch, checks, review, size, auto-merge, queue, labels and agents.
  card(o, pr, on, i) {
    const g = groupOf(pr.group);
    const look = prLook(o, pr);
    const ag = this.agentsOf(pr);
    const chips = [];
    const id = (k) => `${k}-${pr.key}`;
    chips.push(chip(o, id("br"), [icon("branch", o.dim, 13), pr.head], { mono: true }));
    if (pr.checks) {
      const c = checkLook(o, pr.checks);
      chips.push(chip(o, id("ck"), [icon(c.icon, c.color, 12), `checks ${c.word}`], { color: c.color }));
    }
    if (pr.conflicts) chips.push(chip(o, id("cf"), ["conflicts"], { color: o.fix }));
    if (pr.review === "APPROVED") chips.push(chip(o, id("rv"), [icon("check", o.review, 12), "approved"], { color: o.review }));
    else if (pr.review === "CHANGES_REQUESTED") chips.push(chip(o, id("rv"), ["changes requested"], { color: o.fix }));
    else if (pr.review === "REVIEW_REQUIRED") chips.push(chip(o, id("rv"), ["review required"]));
    chips.push(chip(o, id("sz"), [div().text_color(o.review).child(`+${pr.additions}`), div().text_color(o.fix).child(`−${pr.deletions}`)]));
    if (pr.auto) chips.push(chip(o, id("am"), [`auto-merge · ${pr.auto.toLowerCase()}`], { color: o.accent }));
    if (pr.queue) chips.push(chip(o, id("q"), [icon("queue", o.accent, 12), `queued · ${pr.queue.position}`], { color: o.accent }));
    for (const l of pr.labels.slice(0, 3)) chips.push(chip(o, id(`lb${l.name}`), [div().w(7).h(7).rounded_full().bg(`#${l.color}`), l.name]));
    if (ag.length) {
      const busy = ag.find((a) => a.status === "working");
      chips.push(chip(o, id("ag"), [busy ? icon("work", o.work, 12).spin(1100) : icon("person", o.muted, 12), ag.length === 1 ? ag[0].name : `${ag.length} agents`]));
    }
    if (this.treeOf(pr)) chips.push(chip(o, id("wt"), [icon("worktree", o.dim, 12), "worktree"]));
    return h_flex()
      .id(`pr-${pr.key}`)
      .flex_none()
      .items_stretch()
      .rounded(10)
      .overflow_hidden()
      .when(on, (el) => el.bg(o.raised).shadow_md())
      .when(!on, (el) => el.hover((el) => el.bg(o.raised)))
      .cursor_pointer()
      .h(CARD_H - 2)
      // The chosen one's mark, in its group's colour.
      .child(v_flex().w(3).ml(12).flex_none().pt(12).pb(12).child(div().flex_1().min_h(16).rounded(2).when(on, (el) => el.bg(o[g.tone]))))
      .child(
        h_flex().flex_1().min_w(0).items_start().gap(10).pl(8).pr(14).pt(11).pb(12)
          .child(div().flex_none().pt(1).child(icon(look.icon, look.color)))
          .child(
            v_flex().flex_1().min_w(0).gap(7)
              .child(
                h_flex().gap(8).items_center()
                  .child(div().min_w(0).truncate().text_size(14.5).font_semibold().text_color(o.fg).child(pr.title))
                  .child(div().flex_none().font_family(MONO).text_size(12).text_color(o.muted).child(`#${pr.number}`))
                  .child(div().flex_1())
                  .child(div().flex_none().text_size(12).text_color(o.dim).child(`${pr.repo.split("/")[1]} · ${pr.author} · ${ago(pr.updated)}`)),
              )
              // One line of chips, so every card is as tall: the list keeps
              // the chosen one in sight by their heights.
              .child(h_flex().gap(6).items_center().overflow_hidden().children(chips)),
          ),
      );
  }

  // A tab's name: the repo tab's is its repo's; short, where it's tight.
  tabLabel(tb, short) {
    if (tb.id === "repo" && this.repo) return this.repo.name;
    return short ? tb.short ?? tb.label : tb.label;
  }

  heading(o, g, n) {
    return h_flex().flex_none().h(HEADING_H).px(10).pt(8).gap(8).items_center().text_size(10.5)
      .child(div().font_semibold().text_color(o[g.tone]).child(g.label.toUpperCase()))
      .child(div().font_medium().text_color(o.dim).child(String(n)))
      .child(div().flex_1().h(1).bg(o.line));
  }

  tabBar(t, o) {
    return h_flex().flex_none().gap(4).items_center()
      .children(TABS.map((tb) => {
        const on = tb.id === this.tab;
        const l = this.lists[tb.id];
        const label = this.tabLabel(tb, this.width < 700);
        const n = l?.loaded && (tb.id !== "repo" || this.repo) ? `${l.prs.length}${l.next ? "+" : ""}` : "";
        return h_flex().id(`tab-${tb.id}`).flex_none().h(28).px(10).gap(7).items_center().rounded(7).cursor_pointer().text_size(12.5)
          .when(on, (el) => el.bg(o.raised).shadow_sm())
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => {
            this.tab = tb.id;
            localStorage.setItem("tab", tb.id);
            this.at = 0;
            this.picking = false;
            cx.notify();
          })
          // Its icon, the spinner in its place while it loads: the same
          // size, so the tabs never move.
          .child(l?.loading ? icon("work", o.accent, 12).spin(1100) : icon(tb.icon, on ? o.fg : o.dim, 12))
          .child(div().when(on, (el) => el.font_semibold()).when(!on, (el) => el.font_medium()).text_color(on ? o.fg : o.muted).child(label))
          .child(countPill(o, n, on));
      }))
      .child(div().flex_1())
      .when(this.tab === "repo", (el) => el.child(words(o, [[[this.picking && this.repo ? "Back to the repo" : "Change repo", o.accent, (cx) => {
        if (this.picking && this.repo) {
          this.picking = false;
          return cx.notify();
        }
        this.showRepos(cx);
      }]]], "chg")));
  }

  note(o, text, color) {
    return div().px(14).py(10).text_size(12.8).text_color(color ?? o.dim).child(text);
  }

  // The list: notes about it (an error, empty, loading), and its entries,
  // headings and rows (pull requests, or repos to pick), each of a fixed
  // height, for the virtual list that keeps the chosen row in sight.
  listBody(o) {
    const notes = [];
    const entries = [];
    const after = [];
    this.entryOf = [];
    if (this.pickingRepo()) {
      const rs = this.shownRepos();
      this.at = Math.max(0, Math.min(this.at, rs.length - 1));
      if (!this.repos) notes.push(this.note(o, "The shown space isn't in a GitHub repo. Change repo to pick one."));
      else if (this.repos.loading) notes.push(this.note(o, "Loading your repos…"));
      else if (this.repos.error) notes.push(this.note(o, this.repos.error, o.fix));
      rs.forEach((r, i) => {
        const on = i === this.at;
        this.entryOf[i] = entries.length;
        entries.push({ key: `repo-${r.repo}`, row: i, h: REPO_H, el: () => div().h(REPO_H).pb(2).child(
          h_flex().h(REPO_H - 2).px(14).gap(10).items_center().rounded(8).cursor_pointer()
            .when(on, (el) => el.bg(o.raised))
            .when(!on, (el) => el.hover((s) => s.bg(o.raised)))
            .child(icon("pr", o.dim, 14))
            .child(div().flex_1().truncate().font_family(MONO).text_size(12.5).text_color(o.fg).child(r.repo))
            .child(div().flex_none().text_size(11.5).text_color(o.dim).child(`pushed ${ago(r.pushed)}`))) });
      });
      return { notes, entries, after };
    }
    const l = this.lists[this.tab];
    const shown = this.shown;
    // Rows from the cache say so, quietly: being refreshed, or why they
    // couldn't be, and how old they are.
    if (l?.error) notes.push(this.note(o, l.cached ? staleMark(true, l.saved, l.error) : l.error, o.fix));
    else if (!shown.length) {
      const empty = this.err ? "" : !l?.loaded || l.loading ? "Loading…" : this.filter ? "No pull request matches." : this.tab === "review" ? "Nothing waiting on your review." : "No open pull requests.";
      if (empty) notes.push(this.note(o, empty));
    }
    let last = null;
    shown.forEach((pr, i) => {
      if (pr.group !== last) {
        const g = groupOf(pr.group);
        const n = shown.filter((p) => p.group === pr.group).length;
        entries.push({ key: `h-${pr.group}`, h: HEADING_H, el: () => this.heading(o, g, n) });
        last = pr.group;
      }
      this.entryOf[i] = entries.length;
      entries.push({ key: `pr-${pr.key}`, row: i, h: CARD_H, el: () => div().h(CARD_H).pb(2).child(this.card(o, pr, i === this.at, i)) });
    });
    if (l?.next) after.push(div().px(14).py(6).text_size(12).text_color(o.dim).child(l.loading ? "Loading more…" : "More below: ↓ loads them"));
    if (l?.cached && !l.error && shown.length) after.push(div().px(14).py(6).text_size(11.5).text_color(o.dim).child(staleMark(true, l.saved, "", this.who == null || Boolean(l.loading))));
    if (l?.warning) after.push(div().px(14).py(6).text_size(11.5).text_color(o.dim).child(l.warning));
    return { notes, entries, after };
  }

  listView(o) {
    const { notes, entries, after } = this.listBody(o);
    return v_flex().flex_1().min_h(0).gap(2)
      .children(notes)
      .when(entries.length > 0, (el) => el.child(
        div().relative().h(Math.min(LIST_H, entries.reduce((h, e) => h + e.h, 0))).min_h(0).flex_shrink(1)
          .child(v_virtual_list("gh-rows", entries.length, entries.map((e) => e.h), (i) => entries[i].key,
            (range) => entries.slice(range.start, range.end).map((e) => e.el())).track_scroll(this.scroll).size_full()
            // A click chooses a row; on the chosen one, opens it.
            .on_item_click((key, cx) => {
              const e = entries.find((x) => x.key === key);
              if (e?.row == null) return;
              if (e.row === this.at) return this.enter(cx);
              this.at = e.row;
              cx.notify();
            }))
          .child(Scrollbar.vertical("gh-rows").absolute().inset_0())))
      .children(after);
  }

  // Keeps the chosen row in sight: the first, with its heading.
  follow() {
    const e = this.entryOf?.[this.at];
    if (e == null) return;
    this.scroll.scroll_to_item(this.at === 0 ? 0 : e);
  }

  // The PR screen: what it is (state, title, author, branch, size), its
  // tabs, and the shown tab, every tab as tall so switching never jumps.
  prView(o) {
    // Opened straight on a PR, `cur` has only its number: the header reads
    // the detail too, cached or not (it never goes into `cur` or the lists).
    const pr = this.direct && this.detail ? { ...this.cur, ...this.detail } : this.cur;
    const d = this.detail;
    const info = this.detailInfo;
    const mark = staleMark(Boolean(info?.cached), info?.at, info?.error ?? "");
    // The mark is about the Overview's cache: shown with it, and cut short
    // (an error can be long) so the review chip stays whole.
    const shownMark = this.prTab === "overview" ? mark : "";
    const look = prLook(o, pr);
    const stateWord = pr.state === "MERGED" ? "Merged" : pr.state === "CLOSED" ? "Closed" : pr.draft ? "Draft" : pr.state ? "Open" : "";
    const now = Date.now();
    const from = this.direct && this.backTo?.label ? this.backTo.label : this.direct && this.from === "recap" ? "Recap" : this.tabLabel(TABS.find((x) => x.id === this.tab), true);
    const body = this.prTab === "checks" ? this.checksTab(o) : this.prTab === "files" ? this.files.view(o) : this.overviewTab(o);
    // The pending review, as the Files tab last read it (absent until it has).
    const chipText = this.files ? reviewChip(this.files.review, Boolean(this.files.data?.more)) : "";

    return v_flex().flex_1().min_h(0).gap(this.pane ? 8 : 10)
      .child(
        h_flex().flex_none().gap(10).items_center()
          .when(!this.home, (el) => el.child(h_flex().id("back").flex_none().h(24).px(8).gap(4).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(o.raised))
            .on_click((_e, cx) => this.back(cx))
            .child(icon("back", o.muted, 13))
            .child(div().text_size(12).text_color(o.muted).child(from))))
          .when(Boolean(stateWord), (el) => el.child(chip(o, "state", [icon(look.icon, look.color, 12), stateWord], { color: look.color })))
          .child(div().font_family(MONO).text_size(12.5).text_color(o.muted).child(`#${pr.number}`))
          .child(div().text_size(12.5).text_color(o.dim).child(pr.repo))
          .child(div().flex_1())
          // On Files changed the tabs' row has the review's button instead.
          .when(Boolean(chipText) && this.prTab !== "files", (el) => el.child(chip(o, "review", [icon("pr", o.work, 12), chipText], { color: o.work, click: (cx) => this.setPrTab("files", cx) })))
          .when(Boolean(shownMark), (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(info?.error ? o.fix : o.dim).child(shownMark)))
          .when(Boolean(pr.updated) && !shownMark, (el) => el.child(div().text_size(12).text_color(o.dim).child(`updated ${ago(pr.updated, now)}`)))
          .child(h_flex().flex_none().gap(2).items_center()
            .child(iconBtn(o, "pr-web", "external", "Open on GitHub", (cx) => this.open(this.tabLink(), cx)))
            .child(iconBtn(o, "pr-copy", "link", "Copy link", (cx) => this.copy(this.tabLink(), cx)))
            .child(iconBtn(o, "pr-reload", "reload", "Reload (⌘R)", (cx) => this.reload(cx)))),
      )
      .child(div().flex_none().text_size(17).font_semibold().text_color(o.fg).line_height(1.35).child(pr.title))
      .when(Boolean(d), (el) => el.child(
        h_flex().flex_none().gap(8).flex_wrap().items_center().text_size(12)
          .child(icon("person", o.dim, 13))
          .child(div().font_medium().text_color(o.fg).child(d.author))
          .child(chip(o, "head", [icon("branch", o.dim, 13), d.head], { mono: true }))
          .child(div().text_color(o.dim).child("→"))
          .child(chip(o, "base", [d.base], { mono: true }))
          .child(div().font_family(MONO).text_color(o.review).child(`+${d.additions}`))
          .child(div().font_family(MONO).text_color(o.fix).child(`−${d.deletions}`)),
      ))
      .child(this.prTabs(o))
      // The popup's tab is a fixed height; a pane's takes what its pane
      // has, and tells the Files tab (its lists are placed by height).
      .child(v_flex().id("pr-tab").min_h(0)
        .when(!this.pane, (el) => el.h(PR_BODY_H).flex_shrink(1))
        .when(this.pane, (el) => el.flex_1().on_size_change((size, cx) => {
          if (Math.abs(size.height - this.filesUI.height) > 4) {
            this.filesUI.height = Math.max(200, size.height);
            cx.notify();
          }
        }))
        .child(body));
  }

  // The PR screen's tabs, each past Overview with its count; and on Files
  // changed, at their right as on GitHub, the button that submits a review.
  prTabs(o) {
    const d = this.detail;
    const counts = { checks: d ? String(d.checkList.length) : "", files: d ? String(d.files) : "" };
    const pending = this.files?.review?.comments ?? 0;
    return h_flex().flex_none().gap(4).items_center().border_b_1().border_color(o.line)
      .children(PR_TABS.map((tb) => {
        const on = tb.id === this.prTab;
        return h_flex().id(`prtab-${tb.id}`).flex_none().h(34).px(10).gap(7).items_center().cursor_pointer()
          .when(on, (el) => el.border_b_2().border_color(o.accent))
          .when(!on, (el) => el.hover((s) => s.bg(o.raised)))
          .on_click((_e, cx) => {
            this.setPrTab(tb.id, cx);
            this.keys.focus();
          })
          .child(div().text_size(12.5).when(on, (el) => el.font_semibold()).when(!on, (el) => el.font_medium()).text_color(on ? o.fg : o.muted).child(tb.label))
          .when(tb.id in counts, (el) => el.child(countPill(o, counts[tb.id], on)));
      }))
      .child(div().flex_1())
      .when(this.prTab === "files" && Boolean(this.files), (el) => el.child(
        btn(o, "review-btn", pending > 0 ? `Finish your review · ${pending}` : "Review changes", (cx) => this.files.button("submit", cx), { kind: "go" })));
  }

  // What a tab shows before the PR's detail has come: loading, or why not.
  waiting(o) {
    return div().text_size(12.8).text_color(this.err ? o.fix : o.dim).child(this.err || "Loading…");
  }

  // Overview: whether it can merge, a strip of its checks, threads and
  // approvals, and its description; at the side, who's on it and what it's
  // linked to. Narrow, the side comes between.
  overviewTab(o) {
    const d = this.detail;
    if (!d) return this.waiting(o);
    const pr = this.cur;
    const wide = this.width >= 820;
    const main = v_flex().flex_1().min_w(0).min_h(0).gap(wide ? 12 : 8)
      .child(this.readiness(o, d, wide))
      .when(!wide, (el) => el.child(this.prSide(o, d, false)))
      .child(v_flex().id("pr-body").flex_1().min_h(0).overflow_y_scrollbar().pr(6)
        .child(TextView.markdown(`md-${pr.key}`, d.body).selectable(true).text_size(13).text_color(o.muted).on_link_click((url, cx) => this.open(url, cx))));
    if (!wide) return main;
    return h_flex().flex_1().min_h(0).gap(16).items_stretch().child(main).child(this.prSide(o, d, true));
  }

  // Whether it can merge, and if not why not, in its tone, with the way to;
  // under it, its checks, unresolved threads and approvals.
  readiness(o, d, wide = true) {
    const toneIcon = { ok: "done", err: "fix", queue: "queue", merged: "merged" }[d.tone] ?? "idle";
    const checks = d.checkList;
    const count = (x) => checks.filter((c) => c.outcome === x).length;
    const approved = d.reviewers.filter((r) => r.state === "APPROVED").length;
    const changes = d.reviewers.filter((r) => r.state === "CHANGES_REQUESTED").length;
    const word = (text, color) => div().text_size(12).text_color(color).child(text);
    const part = (id, title, said, bar, last = false) => v_flex().id(id).flex_1().min_w(0).gap(4).px(12).py(5)
      .when(!last, (el) => el.border_r_1().border_color(o.line))
      .child(h_flex().gap(8).items_center().flex_wrap().child(div().text_size(12.5).font_semibold().text_color(o.fg).child(title)).children(said))
      .child(bar);
    const bar = (parts) => {
      const n = parts.reduce((s, [c]) => s + c, 0);
      return h_flex().w_full().h(4).rounded(2).overflow_hidden().bg(o.line)
        .children(parts.filter(([c]) => c > 0).map(([c, color]) => div().h_full().w(`${(100 * c) / n}%`).bg(color)));
    };
    return v_flex().flex_none().rounded(8).border_1().border_color(o.line).overflow_hidden()
      .child(
        h_flex().gap(10).items_center().px(12).py(5).bg(tint(toneColor(o, d.tone), 0.12))
          .child(icon(toneIcon, toneColor(o, d.tone), 15))
          .child(div().flex_1().min_w(0).font_medium().text_color(o.fg).child(d.ready))
          .when(Boolean(d.auto && d.state === "OPEN"), (el) => el.child(chip(o, "auto", [`auto-merge on · ${d.auto.toLowerCase()}`], { color: o.accent })))
          .when(d.state === "OPEN", (el) => el.child(btn(o, "draft-btn", d.draft ? "Ready for review" : "Convert to draft", (cx) => this.toggleDraft(cx), { h: 24 })))
          .when(d.state === "OPEN" && d.merge.length > 0, (el) => el.child(h_flex().id("merge-btn").flex_none().h(24).px(10).items_center().rounded(6)
            .bg(o.accent).cursor_pointer().hover((s) => s.opacity(0.85))
            .on_click((_e, cx) => this.mergeMenu(cx))
            .child(div().text_size(12).font_semibold().text_color(o.surface).child(d.queueOn ? "Merge queue…" : "Merge…")))),
      )
      .child(
        h_flex().items_stretch().border_t_1().border_color(o.line).bg(o.sunk)
          // Narrow, the checks have a column of their own under this box.
          .when(wide, (el) => el.child(part("ov-checks", "Checks",
            checks.length ? CHECK_ORDER.filter(count).map((x) => word(`${count(x)} ${checkLook(o, x).word}`, checkLook(o, x).color)) : [word("none", o.dim)],
            bar(CHECK_ORDER.map((x) => [count(x), checkLook(o, x).color])))))
          .child(part("ov-threads", "Threads",
            [d.threads ? word(`${d.threads} unresolved`, o.work) : word("none unresolved", o.dim)],
            bar([[d.threads, o.work]])))
          .child(part("ov-reviews", "Approvals",
            approved || changes
              ? [approved ? word(`${approved} approved`, o.review) : null, changes ? word(`${changes} want changes`, o.fix) : null].filter(Boolean)
              : [word("none yet", o.dim)],
            bar([[approved, o.review], [changes, o.fix], [d.reviewers.length - approved - changes, o.dim]]), true)),
      );
  }

  // Overview's side: its worktree and agent buttons, its agents, reviewers,
  // issue and worktree, labels. `wide`: a column beside the description;
  // else lines above it.
  prSide(o, d, wide) {
    const pr = this.cur;
    const tree = this.treeOf(pr);
    const ag = this.agentsOf(pr);
    const issueKey = issueOf(pr, d.body);
    const section = (title, kids) => v_flex().flex_none().gap(6)
      .child(div().text_size(10.5).font_semibold().text_color(o.dim).child(title))
      .children(kids);
    const reviewer = (r) => chip(o, `rv-${r.name}`, [
      r.state === "APPROVED" ? icon("check", o.review, 12) : r.state === "CHANGES_REQUESTED" ? icon("cross", o.fix, 12) : r.state === "PENDING" ? icon("idle", o.work, 12) : null,
      r.name, r.state === "PENDING" ? "requested" : r.state === "COMMENTED" ? "commented" : null,
    ], { color: r.state === "APPROVED" ? o.review : r.state === "CHANGES_REQUESTED" ? o.fix : null });
    const work = [
      btn(o, "tree-btn", tree ? "Open worktree" : "Make a worktree", (cx) => this.worktree(cx, false), { glyph: "worktree", h: 24 }),
      btn(o, "agent-btn", "Start an agent", (cx) => this.worktree(cx, true), { glyph: "play", h: 24 }),
    ];
    const reviewers = d.reviewers.length ? d.reviewers.map(reviewer) : [div().text_size(12).text_color(o.dim).child("none yet")];
    const linked = [
      issueKey ? chip(o, "issue", [icon("pr", o.accent, 12), issueKey, this.linear ? "in Linear" : null], { color: o.accent, click: (cx) => this.openIssue(issueKey, cx) }) : null,
      tree ? chip(o, "tree", [icon("worktree", o.accent, 12), "worktree"], { color: o.accent }) : div().text_size(12).text_color(o.dim).child("no worktree yet"),
    ].filter(Boolean);
    const labels = d.labels.map((l) => chip(o, `lb-${l.name}`, [div().w(7).h(7).rounded_full().bg(`#${l.color}`), l.name]));
    const shownAgents = ag.slice(0, 4);
    if (!wide) {
      // Above the description: the buttons on a line, then columns side
      // by side: reviewers, stacked; linked and labels, a row each; checks,
      // a line per outcome, the failing and running ones by name. An agent
      // is one line.
      const title = (text) => div().flex_none().text_size(10.5).font_semibold().text_color(o.dim).child(text);
      const column = (text, kids) => v_flex().flex_none().gap(4).items_start().child(title(text)).children(kids);
      const row = (text, kids) => h_flex().gap(6).items_center().flex_wrap().child(div().flex_none().w(46).child(title(text))).children(kids);
      const NAMED = 3;
      const checkLines = CHECK_ORDER.flatMap((x) => {
        const cs = d.checkList.filter((c) => c.outcome === x);
        const cl = checkLook(o, x);
        const line = (text) => h_flex().h(20).gap(5).items_center().child(icon(cl.icon, cl.color, 12))
          .child(div().max_w(220).truncate().text_size(12).text_color(cl.color).child(text));
        if (!cs.length) return [];
        // Passing and skipped are a count; what needs a look is named.
        if (x === "pass" || x === "skip") return [line(`${cs.length} ${cl.word}`)];
        return [...cs.slice(0, NAMED).map((c) => line(`${c.name} ${cl.word}`)), ...(cs.length > NAMED ? [line(`${cs.length - NAMED} more ${cl.word}`)] : [])];
      });
      return v_flex().id("pr-side").flex_none().gap(8)
        .child(h_flex().flex_none().gap(6).flex_wrap().children(work))
        .child(h_flex().flex_none().gap(28).items_start()
          .child(column("REVIEWERS", reviewers))
          .child(v_flex().flex_1().min_w(0).gap(6)
            .child(row("LINKED", linked))
            .when(labels.length > 0, (el) => el.child(row("LABELS", labels))))
          .child(v_flex().id("side-checks").flex_none().gap(2).items_start().cursor_pointer()
            .on_click((_e, cx) => this.setPrTab("checks", cx))
            .child(title("CHECKS"))
            .children(checkLines.length ? checkLines : [div().text_size(12).text_color(o.dim).child("none")])))
        .when(shownAgents.length > 0, (el) => el.child(h_flex().gap(6).items_start()
          .child(h_flex().flex_none().h(24).items_center().child(title(`AGENTS ${ag.length}`)))
          .child(v_flex().flex_1().min_w(0).children(shownAgents.map((a, i) => this.agentRow(o, a, i, true))))));
    }
    const sections = [
      section("WORK ON IT", [h_flex().gap(6).flex_wrap().children(work)]),
      ag.length ? section(`AGENTS ${ag.length}`, shownAgents.map((a, i) => this.agentRow(o, a, i))) : null,
      section("REVIEWERS", [h_flex().gap(6).flex_wrap().children(reviewers)]),
      section("LINKED", [h_flex().gap(6).flex_wrap().items_center().children(linked)]),
      labels.length ? section("LABELS", [h_flex().gap(6).flex_wrap().children(labels)]) : null,
    ].filter(Boolean);
    return v_flex().id("pr-side").flex_none().gap(14)
      .w(SIDE_W).min_h(0).pl(16).border_l_1().border_color(o.line).overflow_y_scrollbar()
      .children(sections);
  }

  // One of its agents: what it's called and doing; how it's on the PR,
  // where. `oneLine`: all of it on one line, above the description.
  agentRow(o, a, i, oneLine = false) {
    const mark = a.status === "working" ? div().relative().flex_none().w(14).h(14).child(icon("work", o.work, 14).spin(1100))
      : a.status === "blocked" ? icon("need", o.need, 14) : icon(a.status ? "idle" : "person", o.dim, 14);
    if (oneLine) {
      return h_flex().id(`ag-${i}`).flex_none().h(24).px(6).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(o.raised))
        .on_click((_e, cx) => this.goToAgent(a, cx))
        .child(mark)
        .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(o.fg).child(a.name))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(o.dim).child(`${a.part} · ${a.machine ?? "this computer"}`))
        .child(div().flex_none().text_size(11.5).text_color(a.resume ? o.accent : o.dim).child(a.resume ? "resume" : a.status ?? ""));
    }
    return v_flex().id(`ag-${i}`).flex_none().px(6).py(4).gap(2).rounded(6).cursor_pointer().hover((s) => s.bg(o.raised))
      .on_click((_e, cx) => this.goToAgent(a, cx))
      .child(h_flex().gap(8).items_center()
        .child(a.status === "working" ? div().relative().flex_none().w(14).h(14).child(icon("work", o.work, 14).spin(1100))
          : a.status === "blocked" ? icon("need", o.need, 14) : icon(a.status ? "idle" : "person", o.dim, 14))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(o.fg).child(a.name))
        .child(div().flex_none().text_size(11.5).text_color(a.resume ? o.accent : o.dim).child(a.resume ? "resume" : a.status ?? "")))
      .child(div().pl(22).truncate().text_size(11.5).text_color(o.dim).child(`${a.part} · ${a.machine ?? "this computer"}`));
  }

  // Its checks, failing first, then running, passing, skipped.
  shownChecks() {
    const rank = (c) => {
      const i = CHECK_ORDER.indexOf(c.outcome);
      return i < 0 ? CHECK_ORDER.length : i;
    };
    return [...(this.detail?.checkList ?? [])].sort((a, b) => rank(a) - rank(b));
  }

  // Checks: every check, one chosen; enter or a click on the chosen one
  // opens its run.
  checksTab(o) {
    if (!this.detail) return this.waiting(o);
    const cs = this.shownChecks();
    if (!cs.length) return div().text_size(12.8).text_color(o.dim).child("No checks ran on it.");
    this.checkAt = Math.max(0, Math.min(this.checkAt, cs.length - 1));
    const count = (x) => cs.filter((c) => c.outcome === x).length;
    return v_flex().flex_1().min_h(0).gap(8)
      .child(h_flex().flex_none().gap(10).items_center().px(8)
        .child(h_flex().flex_none().w(140).h(6).rounded(3).overflow_hidden().bg(o.line)
          .children(CHECK_ORDER.filter(count).map((x) => div().h_full().w(`${(100 * count(x)) / cs.length}%`).bg(checkLook(o, x).color))))
        .children(CHECK_ORDER.filter(count).map((x) => div().text_size(12).text_color(checkLook(o, x).color).child(`${count(x)} ${checkLook(o, x).word}`))))
      .child(v_flex().id("checks").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.checkScroll)
        .children(cs.map((c, i) => {
          const on = i === this.checkAt;
          const cl = checkLook(o, c.outcome);
          return h_flex().id(`chk-${i}`).flex_none().h(30).px(8).gap(10).items_center().rounded(6).cursor_pointer()
            .when(on, (el) => el.bg(tint(o.accent, 0.14)))
            .when(!on, (el) => el.hover((s) => s.bg(o.raised)))
            .on_click((_e, cx) => {
              if (on) return this.checksKey("enter", cx);
              this.checkAt = i;
              cx.notify();
            })
            .child(icon(cl.icon, cl.color, 13))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(on ? o.fg : o.muted).child(c.name))
            .when(c.required, (el) => el.child(chip(o, `chk-req-${i}`, ["required"])))
            .child(div().flex_none().w(64).text_size(11.5).text_color(cl.color).child(cl.word))
            .child(c.url ? iconBtn(o, `chk-open-${i}`, "external", "Open its run", (cx) => this.open(c.url, cx), { size: 12 }) : div().flex_none().w(23));
        })));
  }

  // A menu is drawn, and has the keys, only off the PR screen or on its
  // Overview.
  menuShown() {
    return Boolean(this.menu) && (this.screen !== "pr" || this.prTab === "overview");
  }

  menuView(o) {
    const m = this.menu;
    return v_flex().flex_none().gap(2).p(10).rounded(10).border_1().border_color(o.line).bg(o.raised).shadow_md()
      .child(div().px(6).pb(6).text_size(13).font_semibold().text_color(o.fg).child(m.title))
      .children(m.items.map((it, i) => {
        const on = i === m.at;
        return h_flex().id(`mi-${i}`).h(30).px(8).gap(10).items_center().rounded(6).cursor_pointer()
          .when(on, (el) => el.bg(tint(o.accent, 0.18)))
          .when(!on, (el) => el.hover((s) => s.bg(o.sunk)))
          .on_click((_e, cx) => this.choose(it, cx))
          .child(div().text_size(13).when(on, (el) => el.font_medium()).text_color(on ? o.fg : o.muted).child(it.label));
      }));
  }

  // The keys left, for the foot: moves, enter on what's chosen, esc. What
  // changes or opens something is a button where it acts.
  footer(o) {
    const k = (keys, label) => hint(o, keys, label);
    if (this.menuShown()) return [k(["↑", "↓"], "choose"), k(["enter"], "do it"), k(["esc"], "cancel")];
    if (this.screen === "pr") {
      // A pane on its PR has nowhere to go back to.
      const back = this.home ? [] : [k(["esc"], "back")];
      const reload = k(["cmd-r"], "reload");
      // While a text box of its has the keyboard (or it asks something),
      // esc is its own.
      if (this.prTab === "files") return this.files.typing || this.files.modal() ? this.files.footer(k) : [...this.files.footer(k), reload, ...back];
      if (this.prTab === "checks") return [k(["↑", "↓"], "choose"), k(["enter"], "open its run"), reload, ...back];
      return [reload, ...back];
    }
    return [
      k(["↑", "↓"], "choose"),
      k(["enter"], "open"),
      k(["←", "→"], "tabs"),
      k(["cmd-r"], "reload"),
      ...(this.pane ? [] : [k(["esc"], "close")]),
    ];
  }

  // One line at the foot (sent.js noteLines). A held one isn't cut short
  // (what's not known is at its end), and has its own ×, which dismisses it.
  noteView(o, n, i) {
    const color = n.kind === "busy" ? o.accent : n.kind === "flash" ? o.muted : o.fix;
    const text = div().flex_1().min_w(0).text_size(12).text_color(color).child(n.text);
    return h_flex().flex_none().gap(8).items_center()
      .when(n.kind === "busy", (el) => el.child(icon("work", o.accent, 12).spin(1100)))
      .child(n.kind === "held" ? text : text.truncate())
      .when(n.kind === "held", (el) => el.child(h_flex().id(`notice-${i}`).flex_none().p(2).rounded(4).cursor_pointer().hover((s) => s.bg(o.raised))
        .on_click((_e, cx) => {
          this.notices = this.notices.filter((t) => t !== n.text);
          cx.notify();
        })
        .child(icon("cross", o.muted, 12))));
  }

  render() {
    const t = theme();
    const o = tones(t);
    this.shown = this.shownList();
    if (this.screen === "list" && !this.pickingRepo()) this.at = Math.max(0, Math.min(this.at, this.shown.length - 1));
    if (this.screen === "list" && this.shown.length && !this.firstRows.has(this.tab)) {
      this.firstRows.add(this.tab);
      console.log(`github: first rows on ${this.tab} ${Date.now() - this.openedAt}ms after opening${this.lists[this.tab]?.cached ? " (cached)" : ""}`);
    }
    const summary = this.demo ? "Demo · made-up org" : this.login ? `${this.login}${this.on ? ` · on ${this.on}` : ""}` : "";
    const notes = noteLines({ held: this.notices, busy: this.busy, err: this.err, flash: this.flash });
    const pr = this.screen === "pr" && this.cur;

    return v_flex()
      .id("github")
      .w_full()
      .min_h(0)
      .when(this.pane, (el) => el.h_full())
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      // The keyboard: the filter's, in the list (as Recap's), so ↑ ↓ reach the
      // list through it; on a screen without one, the popup's own.
      .when(Boolean(pr), (el) => el.track_focus(this.keys))
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 20) {
          this.width = size.width;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => this.keyDown(e, cx))
      .when(!pr, (el) => el
        .child(
          h_flex().h(36).flex_none().px(12).gap(10).items_center().rounded(9).border_1().border_color(o.line).bg(o.sunk)
            .child(icon("search", o.dim, 15))
            .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(o.fg))
            .child(div().flex_none().text_size(12).text_color(o.muted).child(summary))
            .child(iconBtn(o, "list-reload", "reload", "Reload (⌘R)", (cx) => this.reload(cx))),
        )
        .child(this.tabBar(t, o))
        .child(this.listView(o)))
      .when(Boolean(pr), (el) => el.child(this.prView(o)))
      .when(this.menuShown(), (el) => el.child(this.menuView(o)))
      .children(notes.map((n, i) => this.noteView(o, n, i)))
      .child(h_flex().flex_none().gap(14).flex_wrap().items_center().pt(8).border_t_1().border_color(o.line).children(this.footer(o)));
  }
}

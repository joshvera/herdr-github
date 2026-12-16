// The submit dialog (dialog.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SubmitDialog, DIALOG_NOTES, CHECK_MS, SKEW_MS, CONFIRM_MS } from "../dialog.js";
import { route } from "../reviewkeys.js";

const T0 = 1_800_000_000_000;
const review = (comments, id = "PRR_1") => ({ id, comments });
const open = (r = review(7), mine = false, submitted = null) => new SubmitDialog({ review: r, mine, submitted });
// Picks with the choices focused, as the keys come.
const keys = (d, ks, body = "", t = T0) => ks.map((k, i) => d.key(k, false, body, t + i * 2000));

test("the dialog takes every key while it's open: none of them reach the PR's tabs", () => {
  for (const k of ["tab", "shift-tab", "up", "down", "x", "enter", "escape"]) {
    assert.equal(route({ keyboard: "view", dialog: true }, k, false), "dialog", k);
  }
  assert.equal(route({ keyboard: "body", dialog: true }, "tab", false), "dialog", "tab leaves the body box");
  assert.equal(route({ keyboard: "body", dialog: true }, "1", false), "type", "1 is typed in the body");
  assert.equal(route({ keyboard: "body", dialog: true }, "cmd-enter", false), "send");
});

test("a choice is picked by clicking it, or with ↑ ↓ when the body hasn't the keyboard; no letter or digit picks", () => {
  const d = open();
  assert.deepEqual(d.choose("approve", ""), { do: "none" });
  assert.equal(d.pick, "approve");
  assert.deepEqual(d.key("tab", false, "", T0), { do: "focus-choices" });
  d.key("down", false, "", T0);
  assert.equal(d.pick, "request_changes");
  d.key("down", false, "", T0);
  assert.equal(d.pick, "request_changes", "↓ stops at the last choice: it never reaches discard");
  d.key("up", false, "", T0);
  assert.equal(d.pick, "approve");
  for (const k of ["1", "2", "3", "j", "k", "enter"]) d.key(k, false, "", T0);
  assert.equal(d.pick, "approve");
  assert.equal(d.phase, "choose");
  assert.deepEqual(d.key("tab", false, "", T0), { do: "focus-body" });
});

test("a held key does nothing in the dialog", () => {
  const d = open();
  assert.deepEqual(d.key("2", true, "", T0), { do: "none" });
  assert.equal(d.pick, "comment");
  assert.deepEqual(d.key("cmd-enter", true, "", T0), { do: "none" });
  assert.equal(d.phase, "choose");
});

test("what's offered: no approve or request changes on your own PR; no comment with nothing to say", () => {
  assert.deepEqual(open(review(7), true).offered("").map((c) => c.id), ["comment", "discard"]);
  assert.deepEqual(open(null, false).offered("").map((c) => c.id), ["approve", "request_changes"]);
  assert.deepEqual(open(null, false).offered("lgtm").map((c) => c.id), ["comment", "approve", "request_changes"]);
  const mine = open(review(7), true);
  assert.equal(mine.choose("approve", "").do, "say");
  assert.equal(mine.pick, "comment");
  assert.equal(open(null, false).askDiscard(T0, "").do, "say", "no pending review: nothing to discard");
});

test("submit sends the review shown and the count shown at the press", () => {
  const d = open(review(7));
  d.choose("request_changes", "");
  assert.equal(d.button("Please split this."), "Submit: request changes, 7 comments");
  d.follow(review(8), null, T0 + 1000);
  assert.equal(d.flashing(T0 + 1500), "Now 8");
  const step = d.press(T0 + 2000, false, "Please split this.");
  assert.deepEqual(step, { do: "send", req: { op: "act", do: "submit", reviewId: "PRR_1", count: 8, event: "request_changes", body: "Please split this." } });
  assert.equal(d.phase, "sending");
  assert.equal(d.press(T0 + 4000, false, "x").do, "none", "nothing more while it's out");
});

test("a changed-review refusal keeps the dialog open with the new count, and needs cmd-enter again", () => {
  const d = open(review(7));
  d.press(T0, false, "");
  d.outcome("refused", { error: "Your pending review changed (now 9 comments). Nothing was sent.", changed: true, review: review(9) }, "Your pending review changed (now 9 comments). Nothing was sent.", T0 + 500);
  assert.equal(d.phase, "choose");
  assert.equal(d.count, 9);
  assert.equal(d.flashing(T0 + 600), "Now 9");
  assert.match(d.note, /changed/);
  assert.equal(d.press(T0 + 3000, false, "").req.count, 9);
});

test("one press delivered twice (the body's submit and the key) sends once", () => {
  const d = open(review(1));
  assert.equal(d.press(T0, null, "").do, "send");
  assert.equal(d.press(T0 + 1, false, "").do, "none");
});

test("discard: Discard review…, then the button that says how many, sends the review and count shown", () => {
  const d = open(review(7));
  d.choose("approve", "");
  assert.deepEqual(d.askDiscard(T0, ""), { do: "focus-choices" });
  assert.equal(d.phase, "discard");
  assert.match(d.discardLine(), /its 7 comments\? This cannot be undone\.$/);
  assert.equal(d.discardButton(), "Discard review and 7 comments");
  d.cancelDiscard();
  assert.equal(d.phase, "choose");
  assert.equal(d.pick, "approve", "kept: back to the choice it had");
  d.askDiscard(T0 + 2000, "");
  assert.deepEqual(d.confirmDiscard(T0 + 4000), { do: "send", req: { op: "act", do: "discard", reviewId: "PRR_1", count: 7 } });
});

test("no key discards, and a double click on Discard review… isn't a yes", () => {
  const d = open(review(7));
  d.askDiscard(T0, "");
  for (const k of ["enter", "cmd-enter", "y", "d", "tab"]) assert.deepEqual(d.key(k, false, "", T0 + 5000), { do: "none" }, k);
  assert.equal(d.phase, "discard");
  assert.deepEqual(d.confirmDiscard(T0 + CONFIRM_MS - 1), { do: "none" }, "the click's second half");
  assert.equal(d.confirmDiscard(T0 + CONFIRM_MS).do, "send");
  assert.equal(open(review(7)).confirmDiscard(T0).do, "none", "never without the step before it");
});

test("unknown with a review: the review gone from a later poll means it went through", () => {
  const d = open(review(7));
  d.press(T0, false, "");
  d.outcome("unknown", { error: "x", unknown: true }, "x", T0 + 1000);
  assert.equal(d.note, DIALOG_NOTES.unknown);
  assert.equal(d.poll({ review: null }, T0 + 999), null, "a poll from before the send ended says nothing");
  assert.equal(d.poll({ review: review(7) }, T0 + 2000), "waiting");
  assert.equal(d.poll({ review: null }, T0 + 7000), "sent");
  assert.equal(d.note, DIALOG_NOTES.gone);
});

test("unknown without a review: only a new submitted review of yours, from after the send, counts (A6)", () => {
  const before = { id: "PRR_old", at: T0 - 3_600_000 };
  const d = open(null, false, before);
  d.choose("approve", "");
  d.press(T0, false, "");
  d.outcome("unknown", null, "x", T0 + 1000);
  assert.equal(d.poll({ review: null, submitted: before }, T0 + 2000), "waiting", "the review that was already there");
  assert.equal(d.poll({ review: null, submitted: { id: "PRR_ancient", at: T0 - SKEW_MS - 1 } }, T0 + 7000), "waiting", "older than the send");
  assert.equal(d.poll({ review: null, submitted: { id: "PRR_new", at: T0 - 2000 } }, T0 + 12000), "sent", "GitHub's clock a little behind ours");
});

test("not found in 60 s: could not confirm, and sending again needs a second press", () => {
  const d = open(review(7));
  d.press(T0, false, "");
  d.outcome("unknown", null, "x", T0 + 1000);
  assert.equal(d.tick(T0 + 1000 + CHECK_MS - 1), null);
  d.poll({ review: review(7) }, T0 + 6000);
  assert.equal(d.tick(T0 + 1000 + CHECK_MS), "unconfirmed");
  assert.equal(d.note, DIALOG_NOTES.unconfirmed);
  assert.deepEqual(d.press(T0 + 70000, false, ""), { do: "focus-choices" });
  assert.equal(d.note, DIALOG_NOTES.again);
  assert.equal(d.key("cmd-enter", false, "", T0 + 70001).do, "none", "the same press, again");
  assert.equal(d.key("cmd-enter", false, "", T0 + 71000).do, "send");
});

test("a refused resend still asks first next time", () => {
  const d = open(review(7));
  d.press(T0, false, "");
  d.outcome("unknown", null, "x", T0 + 1000);
  d.poll({ review: review(7) }, T0 + 6000);
  d.tick(T0 + 1000 + CHECK_MS);
  d.press(T0 + 70000, false, "");
  d.key("cmd-enter", false, "", T0 + 71000);
  d.outcome("refused", null, "Can not approve your own pull request", T0 + 72000);
  assert.deepEqual(d.press(T0 + 80000, false, ""), { do: "focus-choices" }, "asks, not sends");
});

test("the count follows a poll while the dialog is open, and says when the review is gone", () => {
  const d = open(review(7));
  d.pick = "discard";
  d.follow(null, null, T0);
  assert.equal(d.countLine(), "No pending comments");
  assert.equal(d.flashing(T0), "Your pending review is gone.");
  assert.equal(d.pick, "comment", "nothing left to discard");
  assert.equal(d.flashing(T0 + 10000), "");
});

// Picks discard and starts the discard step.
const startDiscard = (d, t = T0) => {
  assert.deepEqual(d.askDiscard(t, ""), { do: "focus-choices" });
  assert.equal(d.phase, "discard");
};

test("a poll that changes the count during the discard step cancels it: the line said 7, so 9 is never sent", () => {
  const d = open(review(7));
  startDiscard(d);
  d.follow(review(9), null, T0 + 2000);
  assert.equal(d.phase, "choose", "the step said 7 comments");
  assert.equal(d.flashing(T0 + 2000), "Now 9");
  assert.equal(d.confirmDiscard(T0 + 3000).do, "none", "the button that said 7 sends nothing");
});

test("a poll that swaps the review during the discard step cancels it too", () => {
  const d = open(review(7));
  startDiscard(d);
  d.follow(review(7, "PRR_2"), null, T0 + 2000);
  assert.equal(d.phase, "choose");
  assert.equal(d.reviewId, "PRR_2");
});

test("discard again after an unknown discard asks first, then still has its own step", () => {
  const d = open(review(7));
  startDiscard(d);
  assert.equal(d.confirmDiscard(T0 + 1000).do, "send");
  d.outcome("unknown", null, "x", T0 + 2000);
  d.poll({ review: review(7) }, T0 + 7000);
  d.tick(T0 + 2000 + CHECK_MS);
  assert.equal(d.pick, "discard");
  assert.deepEqual(d.askDiscard(T0 + 70000, ""), { do: "focus-choices" });
  assert.equal(d.phase, "again", "Send again? comes before the discard step");
  assert.equal(d.note, DIALOG_NOTES.again);
  assert.deepEqual(d.press(T0 + 72000, false, ""), { do: "focus-choices" }, "then the discard step, not a send");
  assert.equal(d.phase, "discard");
  assert.deepEqual(d.confirmDiscard(T0 + 74000), { do: "send", req: { op: "act", do: "discard", reviewId: "PRR_1", count: 7 } });
});

test("a poll that didn't say what the review is (left out) changes nothing, and never reads as sent", () => {
  const d = open(review(7), false, { id: "PRR_old", at: T0 - 1000 });
  d.follow(undefined, undefined, T0);
  assert.equal(d.count, 7);
  assert.equal(d.reviewId, "PRR_1");
  assert.equal(d.flashing(T0), "");
  d.press(T0 + 1000, false, "");
  d.outcome("unknown", null, "x", T0 + 2000);
  assert.equal(d.poll({ review: undefined, submitted: undefined }, T0 + 3000), "waiting", "not known isn't gone");
  assert.equal(d.phase, "checking");
});

test("a poll that changes the review while 'Send again?' is asked drops back to the choices: never a send for something else", () => {
  const d = open(review(7));
  startDiscard(d);
  for (const k of "discard") d.key(k, false, "", T0);
  d.key("enter", false, "", T0);
  d.outcome("unknown", null, "x", T0 + 1000);
  d.tick(T0 + 1000 + CHECK_MS);
  d.press(T0 + 70000, false, "lgtm");
  assert.equal(d.phase, "again");
  d.follow(null, null, T0 + 70500); // what a discard that went through looks like
  assert.equal(d.phase, "choose");
  assert.equal(d.note, DIALOG_NOTES.unconfirmed);
  assert.notEqual(d.key("cmd-enter", false, "lgtm", T0 + 71000).do, "send", "not a comment review nobody picked");
  assert.equal(d.phase, "again", "asks again, for what's picked now");
});

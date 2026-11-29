"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "public", "app.js"), "utf8").replace(/\r\n/g, "\n");
function clientFunction(name) {
  const match = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, "m"));
  assert(match, `Missing client function: ${name}`);
  return match[0];
}

function votingContext() {
  const button = { disabled: false };
  const context = vm.createContext({
    state: {
      code: "ABC123", settings: {}, self: { id: "a", active: true, privateCharacter: {} },
      players: [{ id: "a", active: true }, { id: "b", active: true }],
      game: { round: 1, phase: "elimination", judgement: {} }
    },
    pendingJudgementChoice: null, pendingJudgementContext: null,
    $: () => button, render: () => {}, sendAction: async () => false
  });
  vm.runInContext(clientFunction("syncPendingJudgementChoice") + "\n" + clientFunction("confirmPendingJudgementChoice"), context);
  context.syncPendingJudgementChoice();
  return context;
}

function selectCandidate(context, targetId = "b", sanction = "exile") {
  context.pendingJudgementChoice = { targetId, sanction };
  context.syncPendingJudgementChoice();
}

async function testVoting() {
  const context = votingContext();
  selectCandidate(context);
  const choice = context.pendingJudgementChoice;
  context.syncPendingJudgementChoice();
  assert.equal(context.pendingJudgementChoice, choice, "Polling must preserve a valid draft vote");
  await context.confirmPendingJudgementChoice();
  assert.equal(context.pendingJudgementChoice, choice, "A failed request must preserve the draft vote for retry");
  context.sendAction = async (action, payload) => {
    assert.equal(action, "elimination_vote");
    assert.equal(payload, choice);
    return true;
  };
  await context.confirmPendingJudgementChoice();
  assert.equal(context.pendingJudgementChoice, null, "Successful submission clears the draft");

  for (const change of [
    (state) => { state.game.round += 1; },
    (state) => { state.game.phase = "discussion"; },
    (state) => { state.code = "NEW123"; },
    (state) => { state.self.active = false; },
    (state) => { state.self.privateCharacter.detained = true; },
    (state) => { state.self.privateCharacter.silenced = true; },
    (state) => { state.players[1].active = false; },
    (state) => { state.game.judgement.runoff = { active: true, attempt: 2, options: [{ targetId: "b", sanction: "exile" }] }; }
  ]) {
    const next = votingContext();
    selectCandidate(next);
    let requests = 0;
    next.sendAction = async () => { requests += 1; return true; };
    change(next.state);
    await next.confirmPendingJudgementChoice();
    assert.equal(next.pendingJudgementChoice, null);
    assert.equal(requests, 0, "A stale or ineligible vote must never be submitted");
  }
  const runoff = votingContext();
  runoff.state.game.judgement.runoff = { active: true, attempt: 2, options: [{ targetId: "b", sanction: "silence" }] };
  runoff.syncPendingJudgementChoice();
  selectCandidate(runoff, "b", "exile");
  assert.equal(runoff.pendingJudgementChoice, null, "Runoff rejects a sanction outside its options");
  selectCandidate(runoff, "b", "silence");
  assert(runoff.pendingJudgementChoice, "A valid runoff option stays selectable");

  const solo = votingContext();
  selectCandidate(solo, "a");
  assert.equal(solo.pendingJudgementChoice, null, "Normal games disallow self-voting");
  solo.state.settings.soloTestMode = true;
  solo.state.players = [solo.state.players[0]];
  selectCandidate(solo, "a");
  assert(solo.pendingJudgementChoice, "Existing solo self-vote functionality is preserved");
}

async function testForms() {
  function form(label) {
    return {
      button: { textContent: label, disabled: false }, attributes: {},
      addEventListener(type, handler) { this[type] = handler; },
      querySelector() { return this.button; },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; }
    };
  }
  const forms = { createForm: form("Створити"), joinForm: form("Увійти") };
  const errors = [];
  const context = vm.createContext({
    roomFormBusy: false, $: (id) => forms[id],
    document: { querySelectorAll: () => Object.values(forms).map((item) => item.button) },
    toast: (message) => errors.push(message)
  });
  vm.runInContext(clientFunction("bindRoomForm"), context);
  let release;
  let creates = 0;
  let joins = 0;
  const pending = new Promise((resolve) => { release = resolve; });
  context.bindRoomForm("createForm", "Очікування…", async () => { creates += 1; await pending; });
  context.bindRoomForm("joinForm", "Очікування…", async () => { joins += 1; throw new Error("Offline"); });
  const event = { preventDefault() {} };
  const first = forms.createForm.submit(event);
  assert.equal(forms.createForm.attributes["aria-busy"], "true");
  assert.equal(forms.createForm.button.textContent, "Очікування…");
  assert(forms.joinForm.button.disabled);
  await forms.createForm.submit(event);
  await forms.joinForm.submit(event);
  assert.equal(creates, 1, "Double clicks must create only one room");
  assert.equal(joins, 0, "A competing join cannot replace an in-flight create");
  release();
  await first;
  assert.equal(forms.createForm.button.textContent, "Створити");
  assert.equal(forms.createForm.attributes["aria-busy"], undefined);
  assert.equal(forms.joinForm.button.disabled, false);
  await forms.joinForm.submit(event);
  assert.equal(joins, 1);
  assert.deepEqual(errors, ["Offline"]);
  assert.equal(forms.joinForm.button.disabled, false, "Errors must restore the form for retry");
  assert.equal(forms.joinForm.button.textContent, "Увійти");
}

function testRevealSelection() {
  const context = vm.createContext({
    pendingRevealKeys: [], pendingRevealContext: null,
    state: { code: "ABC123", self: { id: "a", privateCharacter: { values: { health: "a", profession: "b", phobia: "c" }, revealed: {}, revealLimit: 2, revealsUsedRound: 0 } }, game: { round: 1, phase: "reveal" } }
  });
  vm.runInContext(clientFunction("syncPendingRevealKeys") + "\n" + clientFunction("updateRevealSelection") + "\n" + clientFunction("newlyRevealedKeys"), context);
  context.syncPendingRevealKeys();
  context.updateRevealSelection("phobia", true, 2);
  context.updateRevealSelection("profession", true, 2);
  assert.equal(context.updateRevealSelection("health", true, 2), false);
  context.syncPendingRevealKeys();
  assert.deepEqual([...context.pendingRevealKeys], ["phobia", "profession"], "Polling preserves click order, not catalogue order");
  context.updateRevealSelection("phobia", false, 2);
  context.updateRevealSelection("phobia", true, 2);
  assert.deepEqual([...context.pendingRevealKeys], ["profession", "phobia"], "Reselecting appends to the reveal sequence");
  context.state.self.privateCharacter.revealed.profession = true;
  context.syncPendingRevealKeys();
  assert.deepEqual([...context.pendingRevealKeys], ["phobia"]);
  context.state.game.round = 2;
  context.syncPendingRevealKeys();
  assert.equal(context.pendingRevealKeys.length, 0);
  const container = { dataset: {}, querySelectorAll: () => [{ dataset: { revealKey: "profession" } }] };
  assert.equal(context.newlyRevealedKeys(container, "a", ["profession"]).size, 0, "Initial load does not animate old reveals");
  assert.deepEqual([...context.newlyRevealedKeys(container, "a", ["profession", "phobia"])], ["phobia"]);
  container.querySelectorAll = () => ["profession", "phobia"].map((revealKey) => ({ dataset: { revealKey } }));
  assert.equal(context.newlyRevealedKeys(container, "a", ["profession", "phobia"]).size, 0, "Unchanged polls must not replay animation");
}

(async () => {
  await testVoting();
  await testForms();
  testRevealSelection();
  console.log("Клієнтські регресії: контекст голосу, повторна спроба, соло-режим і захист форм перевірені.");
})().catch((error) => { console.error(error); process.exitCode = 1; });

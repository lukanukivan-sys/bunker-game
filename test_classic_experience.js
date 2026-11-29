"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { getFreePort, sleep, stopChildProcess, testServerEnv } = require("./test_support");
const { ROOM_SCHEMA } = require("./config/version");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bunker-classic-flow-"));
let child;
let base;
async function api(route, body, who, allowError = false) {
  const response = await fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(who ? { "x-player-id": who.playerId, "x-player-token": who.token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json();
  if (!allowError) assert(response.ok && payload.ok, payload.error || `HTTP ${response.status}`);
  return payload;
}
async function start(port) {
  child = spawn(process.execPath, ["--require", "./test_runtime_setup.js", "server.js"], {
    cwd: __dirname, env: testServerEnv({ DATA_DIR: dataDir, PORT: String(port), HOST: "127.0.0.1" }),
    stdio: ["ignore", "ignore", "pipe", "ipc"]
  });
  child.stderr.on("data", (data) => process.stderr.write(data));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { await api("/api/health"); return; } catch { await sleep(100); }
  }
  throw new Error("Server did not become ready");
}
const stop = () => stopChildProcess(child, { graceMs: 5000, forceMs: 6500 });

(async () => {
  const port = await getFreePort();
  base = `http://127.0.0.1:${port}`;
  await start(port);
  const host = await api("/api/rooms/create", { name: "Класика", mode: "classic", setting: "modern", capacity: 3, rounds: 3, revealsPerRound: 2, characterSetMode: "extended" });
  const action = (who, name, extra = {}, allowError = false) => api(`/api/rooms/${host.code}/action`, { action: name, playerId: who.playerId, token: who.token, ...extra }, who, allowError);
  const state = (who = host) => api(`/api/rooms/${host.code}/state`, null, who);
  const guests = [];
  for (const name of ["Олена", "Марко", "Софія"]) {
    const guest = await api("/api/rooms/join", { code: host.code, name });
    guests.push(guest);
    await action(guest, "ready", { value: true });
  }
  await action(host, "start");
  let current = await state();
  assert.equal(current.game.features.simpleClassic, true);
  assert.deepEqual(current.game.phaseLoop.map((phase) => phase.code), ["reveal", "discussion", "elimination", "round_end"]);
  assert(!current.game.revealStrategy?.enabled);
  assert(!current.self.privateCharacter.revealStrategy);
  const keys = ["phobia", "profession"];
  await action(host, "reveal_many", { keys, strategicChoice: true });
  await action(guests[0], "reveal_many", { keys: ["attitudeToChildren", "health"], strategicChoice: true });
  const rejected = await action(host, "reveal_many", { keys: ["skill"] }, true);
  assert.match(rejected.error, /ліміт/i, "Free choice must still enforce the round limit");
  current = await state(guests[1]);
  assert.deepEqual(Object.keys(current.players.find((player) => player.id === host.playerId).revealed), keys);
  assert.equal(current.players.find((player) => player.id === host.playerId).revealed.health, undefined, "Unrevealed values stay private");

  await stop();
  await start(port);
  current = await state();
  assert.deepEqual(Object.keys(current.players.find((player) => player.id === host.playerId).revealed), keys, "Reveal order survives restart");
  assert.deepEqual(Object.keys(current.players.find((player) => player.id === guests[0].playerId).revealed), ["attitudeToChildren", "health"], "Migration must retain an opened characteristic and its place");
  await action(host, "next_phase");
  assert.equal((await state()).game.phase, "discussion");
  assert.match((await action(host, "request_reveal_category", { targetId: guests[1].playerId, key: "health" }, true)).error, /не використовуються/);
  // A persisted party from the previous rules may be paused at the removed crisis phase.
  await stop();
  const savedFile = path.join(dataDir, ROOM_SCHEMA, `${host.code}.json`);
  const saved = JSON.parse(fs.readFileSync(savedFile, "utf8"));
  saved.room.game.phase = "event";
  saved.room.game.event = { id: "legacy-crisis", resolved: false, choices: [] };
  saved.room.game.eventVotes = { [host.playerId]: "old-choice" };
  saved.room.game.eliminationVotes = { [host.playerId]: { targetId: guests[0].playerId, sanction: "exile" } };
  fs.writeFileSync(savedFile, JSON.stringify(saved));
  await start(port);
  current = await state();
  assert.equal(current.game.phase, "elimination", "Legacy classic crisis resumes at voting");
  assert.equal(current.game.event, null, "Classic must not generate a crisis");
  assert.equal(current.game.hostDashboard.pending, 4, "Migrated voting starts with no stale votes");
  assert.deepEqual(Object.keys(current.players.find((player) => player.id === host.playerId).revealed), keys);
  for (const voter of [host, ...guests]) {
    await action(voter, "elimination_vote", { targetId: voter.playerId === guests[0].playerId ? "__skip__" : guests[0].playerId, sanction: voter.playerId === guests[0].playerId ? "none" : "exile" });
  }
  await action(host, "next_phase");
  await action(host, "next_phase");
  assert.equal((await state()).game.phase, "final", "Classic reaches the existing final once capacity is met");
  console.log("Класика: вільний вибір, ліміти, порядок відкриття після перезапуску, відсутність криз і фінал перевірені.");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

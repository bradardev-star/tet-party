import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";

const root = resolve(import.meta.dirname, "..");
let server;
let baseUrl;
let databaseDirectory;
let serverOutput = "";

before(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "tet-party-http-"));
  const portServer = createServer();
  await new Promise((resolvePort) => portServer.listen(0, "127.0.0.1", resolvePort));
  const { port } = portServer.address();
  await new Promise((resolvePort, reject) => portServer.close((error) => error ? reject(error) : resolvePort()));
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, NODE_ENV: "test", PORT: String(port), TP_DB_PATH: join(databaseDirectory, "test.sqlite") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.setEncoding("utf8").on("data", (data) => { serverOutput += data; });
  server.stderr.setEncoding("utf8").on("data", (data) => { serverOutput += data; });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`HTTP server exited early: ${serverOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/state`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`HTTP server did not become ready: ${serverOutput}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = once(server, "exit");
    server.kill("SIGTERM");
    await exited;
  }
  if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
});

async function createGuest() {
  const response = await fetch(`${baseUrl}/api/state`);
  const cookie = response.headers.getSetCookie()[0].split(";", 1)[0];
  const state = await response.json();
  return { cookie, playerId: state.playerId };
}

async function request(guest, path, method = "GET", body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Cookie: guest.cookie,
      ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: baseUrl }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, data: await response.json() };
}

test("room state is member-only and only the host can start after readiness", async () => {
  const host = await createGuest();
  const guest = await createGuest();
  const created = await request(host, "/api/rooms", "POST", { game: "baucua", title: "Test room", visibility: "public" });
  assert.equal(created.response.status, 201);
  const code = created.data.room.code;

  const outsiderRead = await request(guest, `/api/rooms/${code}`);
  assert.equal(outsiderRead.response.status, 403);

  const joined = await request(guest, `/api/rooms/${code}/join`, "POST", {});
  assert.equal(joined.response.status, 200);
  const notReady = await request(guest, `/api/rooms/${code}/start`, "POST", {});
  assert.equal(notReady.response.status, 409);
  const markedReady = await request(guest, `/api/rooms/${code}/ready`, "POST", { ready: true });
  assert.equal(markedReady.response.status, 200);

  const started = await request(host, `/api/rooms/${code}/start`, "POST", {});
  assert.equal(started.response.status, 200);
  assert.equal(started.data.room.status, "playing");
  const spectator = await createGuest();
  const spectatorJoin = await request(spectator, `/api/rooms/${code}/join`, "POST", {});
  assert.equal(spectatorJoin.response.status, 200);
  assert.equal(spectatorJoin.data.spectator, true);
  const spectatorChat = await request(spectator, `/api/rooms/${code}/chat`, "POST", { message: "chúc vui" });
  assert.equal(spectatorChat.response.status, 200);
  assert.equal(spectatorChat.data.room.chat.at(-1).message, "chúc vui");
  const hostPrediction = await request(host, `/api/rooms/${code}/action`, "POST", { type: "predict", animal: "bầu" });
  assert.equal(hostPrediction.response.status, 200);
  assert.equal("predictions" in hostPrediction.data.room.gameState, false);
  assert.equal(hostPrediction.data.room.gameState.myPrediction, "bầu");

  const guestRead = await request(guest, `/api/rooms/${code}`);
  assert.equal(guestRead.response.status, 200);
  assert.equal("predictions" in guestRead.data.room.gameState, false);
  assert.equal(guestRead.data.room.gameState.myPrediction, null);
});

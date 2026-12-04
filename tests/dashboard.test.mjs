import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Execute the real refresh/renderer code with DOM, timers and Tauri IPC doubles.
const source = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
  .replace(/^import .*;$/gm, "");
const script = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function snapshot(directory = "/plans", version = "session:1", refreshedAtMs = 1000) {
  return {
    version, refreshedAtMs,
    data: {
      dataDirectory: directory, directoryExists: Boolean(directory), refreshedAtMs,
      plans: [], errors: [], completedPlans: 0, inProgressPlans: 0, blockedPlans: 0,
    },
  };
}

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function app({ stored = "/plans", response = snapshot(), enabled = true } = {}) {
  const timers = new Map();
  const listeners = new Map();
  const requests = [];
  let nextTimer = 0;
  let renders = 0;
  let reply = response;
  let markup = "";
  const clock = { textContent: "" };
  const root = {
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; renders++; },
    querySelector: (selector) => selector === ".refresh-time" ? clock : null,
    querySelectorAll: () => [],
  };
  const document = {
    visibilityState: "visible",
    documentElement: { style: { removeProperty() {}, setProperty() {} }, dataset: {} },
    querySelector: () => root,
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  const storage = new Map([
    ["chasing-plans.data-directory", stored],
    ["chasing-plans.auto-refresh", String(enabled)],
  ]);
  const context = vm.createContext({
    document,
    window: {
      setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    JSON: {
      parse: JSON.parse,
      stringify() { throw new Error("refresh must not stringify dashboard data"); },
    },
    renderSelect: () => "",
    bindSelects() {},
    invoke: async (command, args) => {
      requests.push({ command, ...args });
      const current = reply;
      if (current instanceof Error) throw current;
      return await current;
    },
  });
  vm.runInContext(script, context);
  return {
    requests, timers, clock,
    get renders() { return renders; },
    run: (code) => vm.runInContext(code, context),
    reply: (value) => { reply = value; },
    refresh: async () => { vm.runInContext("void refresh()", context); await settle(); },
    visibility: async (value) => {
      document.visibilityState = value;
      listeners.get("visibilitychange")();
      await settle();
    },
    tick: async () => {
      const [id, timer] = timers.entries().next().value;
      timers.delete(id); timer.fn(); await settle();
    },
  };
}

test("unchanged reply retains plan objects and DOM, updates time and sends known version", async () => {
  const h = app(); await settle();
  assert.equal(h.requests[0].knownVersion, null);
  const data = h.run("data");
  const renders = h.renders;
  h.reply({ version: "session:1", refreshedAtMs: 2000 });
  await h.tick();
  assert.equal(h.requests[1].knownVersion, "session:1");
  assert.equal(h.run("data"), data);
  assert.equal(h.run("data.refreshedAtMs"), 2000);
  assert.equal(h.renders, renders);
  assert.match(h.clock.textContent, /Обновлено/);
});

test("new version replaces snapshot and rerenders", async () => {
  const h = app(); await settle();
  const old = h.run("data"); const renders = h.renders;
  h.reply(snapshot("/plans", "session:2")); await h.tick();
  assert.notEqual(h.run("data"), old);
  assert.equal(h.run("dashboardVersion"), "session:2");
  assert.equal(h.renders, renders + 1);
});

test("no source stops polling; backend-resolved environment source still polls", async () => {
  const empty = app({ stored: "", response: snapshot("") }); await settle();
  assert.equal(empty.timers.size, 0);
  const env = app({ stored: "", response: snapshot("/environment") }); await settle();
  assert.equal(env.timers.size, 1);
});

test("hidden document stops polling, resume refreshes immediately; disabled stays stopped", async () => {
  const h = app(); await settle(); await h.visibility("hidden");
  assert.equal(h.timers.size, 0);
  h.reply({ version: "session:1", refreshedAtMs: 2000 });
  await h.visibility("visible"); assert.equal(h.requests.length, 2);
  assert.equal(h.timers.size, 1);
  h.run("autoRefreshEnabled = false; configureAutoRefresh()");
  await h.visibility("hidden"); await h.visibility("visible");
  assert.equal(h.requests.length, 2); assert.equal(h.timers.size, 0);
  await h.refresh(); assert.equal(h.requests.length, 3);
});

test("source switch during slow IPC ignores stale snapshot and requests the new source", async () => {
  const h = app(); await settle();
  let finish;
  h.reply(new Promise((resolve) => { finish = resolve; }));
  await h.tick(); assert.equal(h.timers.size, 0);
  h.run('configuredDataDirectory = "/other"; void refresh()');
  h.reply(snapshot("/other", "session:3"));
  finish(snapshot("/plans", "session:2")); await settle();
  assert.equal(h.requests.at(-1).dataDirectory, "/other");
  assert.equal(h.requests.at(-1).knownVersion, "session:1");
  assert.equal(h.run("data.dataDirectory"), "/other");
  assert.equal(h.run("dashboardVersion"), "session:3");
  assert.equal(h.timers.size, 1);
});

test("failed IPC keeps known version and retries; short success clears error", async () => {
  const h = app(); await settle();
  h.reply(new Error("IPC failed")); await h.tick();
  assert.match(h.run("lastError"), /IPC failed/);
  assert.equal(h.run("dashboardVersion"), "session:1");
  assert.equal(h.timers.size, 1);
  h.reply({ version: "session:1", refreshedAtMs: 2000 }); await h.tick();
  assert.equal(h.requests.at(-1).knownVersion, "session:1");
  assert.equal(h.run("lastError"), "");
});

test("missing payload for a new version cannot be acknowledged", async () => {
  const h = app(); await settle();
  h.reply({ version: "session:2", refreshedAtMs: 2000 }); await h.tick();
  assert.equal(h.run("dashboardVersion"), "session:1");
  assert.notEqual(h.run("lastError"), "");
  h.reply(snapshot("/plans", "session:2")); await h.tick();
  assert.equal(h.requests.at(-1).knownVersion, "session:1");
  assert.equal(h.run("dashboardVersion"), "session:2");
});

test("inaccessible-source snapshot clears old plans and accepts later recovery", async () => {
  const h = app(); await settle();
  const unavailable = snapshot("/plans", "session:2");
  unavailable.data.directoryExists = false;
  h.reply(unavailable); await h.tick();
  assert.equal(h.run("data.directoryExists"), false);
  assert.equal(h.timers.size, 1);
  h.reply(snapshot("/plans", "session:3")); await h.tick();
  assert.equal(h.run("data.directoryExists"), true);
});

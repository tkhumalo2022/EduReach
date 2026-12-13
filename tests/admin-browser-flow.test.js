import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../admin/admin.js", import.meta.url), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const reply = (status, data) => ({status, ok: status < 300, json: async () => data});

function setup(respond) {
  const nodes = new Map();
  function node() {
    const handlers = new Map();
    const label = {textContent: ""};
    return {handlers, values: {}, disabled: false, hidden: false, textContent: "",
      classList: {add() {}, remove() {}, toggle() {}}, setAttribute() {}, removeAttribute() {}, focus() {}, append() {},
      addEventListener(event, cb) { handlers.set(event, cb); },
      querySelector: () => label, replaceChildren() {}, reset() {}};
  }
  const find = selector => {
    if (selector === "[data-insights-note]") return null;
    if (!nodes.has(selector)) nodes.set(selector, node());
    return nodes.get(selector);
  };
  const calls = [];
  runInNewContext(script, {
    document: {querySelector: find, body: node(), createElement: () => ({})},
    window: {setTimeout}, FormData: class {
      constructor(form) { this.form = form; }
      get(field) { return this.form.values[field]; }
    },
    fetch: async (path, options) => {
      calls.push({path, options});
      if (path.startsWith("/api/wix-content")) return reply(200, {status:"healthy", items:[]});
      return respond(path, options);
    },
  });
  return {find, calls, async signIn(values) {
    const form = find("[data-login-form]");
    form.values = values;
    await form.handlers.get("submit")({preventDefault() {}});
  }, async signOut() { await find("[data-logout]").handlers.get("click")(); }};
}

const fixture = {email:"owner@example.com", password:"aLongExistingPassphrase"};
const session = {name:"Test Admin", csrfToken:"test-fixture"};

test("existing passphrases reach the server exactly as entered", async () => {
  const view = setup(path => path.endsWith("/session") ? reply(401,{authenticated:false}) : reply(200,{session}));
  await tick();
  await view.signIn(fixture);
  const login = view.calls.find(call => call.path.endsWith("/login"));
  assert.equal(login && JSON.parse(login.options.body).password, fixture.password);
  assert.equal(view.find("[data-dashboard-view]").hidden, false);
});

test("session service outage is not presented as an ordinary signed-out state", async () => {
  const view = setup(() => reply(503,{}));
  await tick();
  assert.match(view.find("[data-login-message]").textContent, /session|service/i);
});

test("a failed server-side sign-out remains visibly unconfirmed", async () => {
  const view = setup(path => path.endsWith("/session")
    ? reply(200,{authenticated:true,session}) : reply(503,{}));
  await tick();
  await view.signOut();
  assert.equal(view.find("[data-dashboard-view]").hidden, false);
  assert.match(view.find("[data-logout-message]").textContent, /could not|not confirmed/i);
});

test("a successful server-side sign-out returns to the sign-in form", async () => {
  const view = setup(path => path.endsWith("/session")
    ? reply(200,{authenticated:true,session}) : reply(200,{ok:true}));
  await tick();
  await view.signOut();
  assert.equal(view.calls.find(call => call.path.endsWith("/logout")).options.headers["x-edureach-csrf"], session.csrfToken);
  assert.equal(view.find("[data-dashboard-view]").hidden, true);
  assert.match(view.find("[data-login-message]").textContent, /signed out/i);
});

test("a malformed optional authenticator code does not consume a server attempt", async () => {
  const view = setup(() => reply(401,{authenticated:false}));
  await tick();
  await view.signIn({...fixture,totpCode:"12aa"});
  assert.equal(view.calls.some(call => call.path.endsWith("/login")), false);
  assert.match(view.find("[data-login-message]").textContent, /six-digit/i);
});

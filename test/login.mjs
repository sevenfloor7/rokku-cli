// rokku login: a login that still works is kept without requesting a code; a new code is requested only
// for an expired login, another account or another API.
import assert from "node:assert/strict";
import {readFileSync, writeFileSync} from "node:fs";
import {fakeApi, failure, AGENT, CONVERSATION} from "./fake-api.mjs";

let accepted = "a", infoFails = false, refreshes = true;
const soon = () => new Date(Date.now() + 86400_000).toISOString();
let reportFails = false;
const routes = {
  "PUT /v1/auth/sessions/current/client-capabilities": () => reportFails ? failure(503, 5000, "busy") : {},
  "GET /v1/user/info": r => infoFails ? failure(503, 5000, "down") : r.headers.authorization === `Bearer ${accepted}`
    ? {email: "x@example.com", agents: [{agent_id: AGENT, main_conversation_id: CONVERSATION}]} : failure(401, 2000, "expired"),
  "POST /v1/auth/refresh": () => refreshes ? {access_token: accepted, refresh_token: "r2", access_expires_at: soon()} : failure(401, 2000, "bad refresh"),
  "POST /v1/auth/email/otp/request": () => ({challenge_id: "c1"}),
  "POST /v1/auth/email/otp/verify": () => ({session_id: "s1", access_token: accepted, refresh_token: "r", access_expires_at: soon()}),
};
const api = await fakeApi(routes), other = await fakeApi(routes);
const codes = (server = api) => server.requests.filter(r => r.route === "POST /v1/auth/email/otp/request").length;
const saved = () => readFileSync(api.env.ROKKU_CONFIG, "utf8");
const config = JSON.parse(saved());
const reset = (change = {}) => writeFileSync(api.env.ROKKU_CONFIG, JSON.stringify({...config, ...change}));
// The saved API decides here, not the environment.
delete api.env.ROKKU_API;
const login = (...args) => api.run(["login", ...args], "123456\n");

try {
  for (const args of [[], ["--email", "X@example.com"], ["--api", `${config.api}/`]]) {
    reset();
    const before = saved(), result = await login(...args);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Already logged in as x@example\.com/);
    assert.equal(codes(), 0, `no code for login ${args.join(" ")}`);
    assert.equal(saved(), before, "the saved login is untouched");
  }

  // An access token the server refuses is renewed with the refresh token, still without a code.
  accepted = "b"; reset();
  assert.match((await login()).stdout, /Already logged in/);
  assert.equal(codes(), 0);
  assert.equal(JSON.parse(saved()).refresh_token, "r2");

  // A login that cannot be renewed asks for a code.
  accepted = "c"; refreshes = false; reset();
  assert.match((await login("--email", "x@example.com")).stdout, /^Logged in as x@example\.com/);
  assert.equal(codes(), 1);

  // A login cut short before it reported this CLI's card protocols is finished by the next one, without a code.
  reportFails = true; reset({access_token: "stale"});
  assert.equal((await login("--email", "x@example.com")).code, 5);
  assert.equal(codes(), 2);
  reportFails = false;
  assert.match((await login()).stdout, /Already logged in/);
  assert.ok(JSON.parse(saved()).reported_protocols);
  assert.equal(codes(), 2);

  // Another account, or another API, is a new login.
  accepted = "a"; reset();
  assert.match((await login("--email", "y@example.com")).stdout, /^Logged in as/);
  assert.equal(codes(), 3);
  reset();
  const elsewhere = other.env.ROKKU_API;
  assert.match((await login("--email", "x@example.com", "--api", elsewhere)).stdout, /^Logged in as/);
  assert.equal(codes(other), 1);
  assert.equal(codes(), 3);
  assert.equal(JSON.parse(saved()).api, elsewhere);

  // When Rokku is down nobody can tell whether the login works: say so, and request no code.
  infoFails = true; reset();
  const down = await login("--email", "x@example.com");
  assert.equal(down.code, 5); assert.match(down.stderr, /down/);
  assert.equal(codes(), 3);
} finally { api.close(); other.close(); }
console.log("ok — login keeps a working login and requests a code only when it needs one");

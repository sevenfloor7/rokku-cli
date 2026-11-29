// The CLI goes through HTTP(S)_PROXY when one is set, and says plainly when Rokku can't be reached.
import assert from "node:assert/strict";
import http, {createServer, request as forward} from "node:http";
import {connect} from "node:net";
import {AGENT, fakeApi} from "./fake-api.mjs";

const api = await fakeApi({"GET /v1/user/info": () => ({email: "x@example.com", agents: [{agent_id: AGENT}]})});

// A plain HTTP forward proxy that records what it carried.
const carried = [];
const proxy = createServer((incoming, outgoing) => {
  carried.push(incoming.url);
  const target = new URL(incoming.url);
  incoming.pipe(forward({host: target.hostname, port: target.port, path: target.pathname + target.search, method: incoming.method, headers: incoming.headers},
    upstream => { outgoing.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(outgoing); }));
});
// Some Node builds tunnel through the proxy with CONNECT even for http:// targets.
proxy.on("connect", (incoming, client, head) => {
  carried.push(incoming.url);
  const [host, targetPort] = incoming.url.split(":");
  const upstream = connect(Number(targetPort), host, () => { client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
  upstream.on("error", () => client.destroy());
});
const port = await new Promise(done => proxy.listen(0, "127.0.0.1", () => done(proxy.address().port)));

// Node 24.14+ and 25.4+ have http.setGlobalProxyFromEnv, which the CLI calls; earlier Node needs NODE_USE_ENV_PROXY=1 (22.21+) or can't proxy.
if (http.setGlobalProxyFromEnv) {
  const viaProxy = await api.run(["whoami"], "", {HTTP_PROXY: `http://127.0.0.1:${port}`});
  assert.equal(viaProxy.code, 0, viaProxy.stderr);
  assert.ok(carried.length > 0, `requests go through HTTP_PROXY (proxy saw: ${JSON.stringify(carried)})`);
}

// A port nothing listens on.
const closed = createServer();
const free = await new Promise(done => closed.listen(0, "127.0.0.1", () => done(closed.address().port)));
await new Promise(done => closed.close(done));
const unreachable = await api.run(["whoami"], "", {ROKKU_API: `http://127.0.0.1:${free}`});
assert.equal(unreachable.code, 5);
assert.match(unreachable.stderr, /Could not reach Rokku \(ECONNREFUSED\): check this laptop's network$/);
assert.doesNotMatch(unreachable.stderr, /even hour/);

// A server that accepts the connection and then drops it: a retry, not a network or proxy problem.
const dropper = createServer((incoming) => incoming.socket.destroy());
const dropPort = await new Promise(done => dropper.listen(0, "127.0.0.1", () => done(dropper.address().port)));
const dropped = await api.run(["whoami"], "", {ROKKU_API: `http://127.0.0.1:${dropPort}`, HTTPS_PROXY: "http://127.0.0.1:9"});
assert.equal(dropped.code, 5);
assert.match(dropped.stderr, /The connection to Rokku dropped \([A-Z_]+\)\. Try again\.$/);
assert.doesNotMatch(dropped.stderr, /Node|proxy/);
dropper.close();

proxy.closeAllConnections(); proxy.close(); api.close();
console.log("ok — requests follow HTTP(S)_PROXY; an unreachable Rokku is reported as a network problem");

// Checks that npm trusts this workflow to publish rokku-cli, without publishing anything:
// asks GitHub for an OIDC id token and npm to exchange it, the same exchange `npm publish` makes.
// The short-lived npm token npm returns is thrown away and never printed.
const PACKAGE = "rokku-cli";
const REGISTRY = "https://registry.npmjs.org";
const FIX = `On npmjs.com open ${PACKAGE} > Settings > Trusted Publisher and set GitHub Actions, ` +
  `repository sevenfloor7/rokku-cli, workflow release.yml (no environment).`;
const fail = (title, message) => { console.log(`::error title=${title}::${message}`); process.exit(1); };

const {ACTIONS_ID_TOKEN_REQUEST_URL: requestUrl, ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken} = process.env;
if (!requestUrl || !requestToken) fail("No GitHub OIDC token", "The job needs permissions: id-token: write.");

const url = new URL(requestUrl);
url.searchParams.append("audience", "npm:registry.npmjs.org");
const idResponse = await fetch(url, {headers: {Authorization: `Bearer ${requestToken}`}});
if (!idResponse.ok) fail("No GitHub OIDC token", `GitHub answered HTTP ${idResponse.status} for the id token.`);
const {value: idToken} = await idResponse.json();

const packageResponse = await fetch(`${REGISTRY}/${PACKAGE}`, {method: "HEAD"});
if (packageResponse.status === 404) fail(`${PACKAGE} not on npm`, `${PACKAGE} does not exist on npm yet; publish the first version by hand, then: ${FIX}`);

const exchange = await fetch(`${REGISTRY}/-/npm/v1/oidc/token/exchange/package/${PACKAGE}`,
  {method: "POST", headers: {Authorization: `Bearer ${idToken}`}});
const body = await exchange.json().catch(() => ({}));
if (exchange.ok && body.token) { console.log(`npm trusts this workflow to publish ${PACKAGE}.`); process.exit(0); }
if (exchange.status >= 500 || exchange.status === 429)
  fail("npm unavailable", `npm answered HTTP ${exchange.status}; try again later. This is probably not the Trusted Publisher setting.`);
fail("Trusted Publisher not set up", `npm refused this workflow (HTTP ${exchange.status}${body.message ? `: ${body.message}` : ""}). ${FIX}`);

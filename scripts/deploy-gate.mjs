// The deploy gate for pushes to main.
//   node scripts/deploy-gate.mjs decide      reads the job results from the environment, says whether production may deploy
//   node scripts/deploy-gate.mjs verify-live URL SHA [seconds]   waits until URL serves a page built from SHA
// decide() is a pure function so every case is tested (test/deploy-gate.test.mjs).
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GOOD = "success";

// Returns { deploy, fail, reason }. deploy = run the production deploy steps; fail = the job must end red.
// Anything that is not an explicit "success" counts as not passed: failure, cancelled and skipped all block.
export function decide(input) {
  const { event, ref, skipChecks, results = {}, secretsPresent, checkUrl, sha, latestMain } = input;
  const block = (reason, fail = true) => ({ deploy: false, fail, reason });
  const onMain = ref === "refs/heads/main" && (event === "push" || event === "workflow_dispatch");
  if (!onMain) return block("not a push or manual run on main", false);
  // The skip input exists only on a manual run; on a push it is ignored.
  const emergency = event === "workflow_dispatch" && skipChecks === true;

  if (results.test !== GOOD) return block(`unit tests did not pass (${results.test || "missing"})`);
  if (results.build !== GOOD) return block(`build did not pass (${results.build || "missing"})`);
  if (!secretsPresent) return block("Cloudflare secrets are not set, nothing to deploy", false);

  if (!emergency) {
    if (results.stage !== GOOD) return block(`staging deploy did not pass (${results.stage || "missing"})`);
    if (!checkUrl) return block("no staging URL to check");
    if (results.verify !== GOOD) return block(`browser checks did not pass (${results.verify || "missing"})`);
  }

  if (!latestMain) return block("could not read the current head of main");
  if (latestMain !== sha) return block(`superseded: main is now at ${latestMain.slice(0, 7)}, this run is ${String(sha).slice(0, 7)}`, false);
  return { deploy: true, fail: false, reason: emergency ? "emergency path: browser checks skipped by request" : "tests and browser checks passed on the staged build" };
}

// The build-info meta tag reads "<commit>;<build time>".
export function parseBuildInfo(html) {
  const m = /<meta\s+name="build-info"\s+content="([^";]*);([^"]*)"/.exec(html);
  return m ? { commit: m[1], builtAt: m[2] } : null;
}

async function verifyLive(url, sha, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let last = "no response";
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}verify=${Date.now()}`, { headers: { "cache-control": "no-cache" } });
      const info = parseBuildInfo(await res.text());
      last = !res.ok ? `HTTP ${res.status}` : info ? `serving ${info.commit}` : "no build-info tag";
      if (res.ok && info && info.commit === sha) { console.log(`attempt ${attempt}: ${url} serves ${sha}`); return true; }
    } catch (error) {
      last = String(error.message || error);
    }
    console.log(`attempt ${attempt}: ${last}, want ${sha}`);
    if (Date.now() + 10_000 > deadline) return false;
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const e = process.env;
  if (cmd === "decide") {
    const out = decide({
      event: e.EVENT, ref: e.REF, skipChecks: e.SKIP_CHECKS === "true", secretsPresent: e.SECRETS_PRESENT === "true",
      checkUrl: e.CHECK_URL, sha: e.GITHUB_SHA, latestMain: e.LATEST_MAIN,
      results: { test: e.RESULT_TEST, build: e.RESULT_BUILD, stage: e.RESULT_STAGE, verify: e.RESULT_VERIFY }
    });
    console.log(`${out.deploy ? "DEPLOY" : "NO DEPLOY"}: ${out.reason}`);
    if (e.GITHUB_OUTPUT) appendFileSync(e.GITHUB_OUTPUT, `deploy=${out.deploy}\n`);
    if (out.fail) console.log(`::error::Production not deployed: ${out.reason}`);
    else if (!out.deploy) console.log(`::notice::Production not deployed: ${out.reason}`);
    process.exit(out.fail ? 1 : 0);
  } else if (cmd === "verify-live") {
    const [url, sha, seconds = "300"] = args;
    const ok = await verifyLive(url, sha, Number(seconds));
    if (!ok) console.log(`::error::${url} is not serving ${sha} after ${seconds}s`);
    process.exit(ok ? 0 : 1);
  } else {
    console.error("usage: deploy-gate.mjs decide | verify-live URL SHA [seconds]");
    process.exit(2);
  }
}

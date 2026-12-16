const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { ensurePackagedCalendarEnv } = require("../../scripts/ensure-packaged-calendar-env.js");

function tempEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-calendar-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".env");
}

test("a local package copies the client id from the environment into .env", (t) => {
  const envPath = tempEnv(t);
  fs.writeFileSync(envPath, "OPENAI_API_KEY=keep\n");
  const result = ensurePackagedCalendarEnv({
    envPath,
    env: { MICROSOFT_CALENDAR_CLIENT_ID: "public-client-id" },
  });
  assert.deepEqual(result, { ok: true, wrote: true });
  const written = fs.readFileSync(envPath, "utf8");
  assert.match(written, /^OPENAI_API_KEY=keep$/m);
  assert.match(written, /^MICROSOFT_CALENDAR_CLIENT_ID=public-client-id$/m);
});

test("an existing client id is left in place", (t) => {
  const envPath = tempEnv(t);
  fs.writeFileSync(envPath, "MICROSOFT_CALENDAR_CLIENT_ID=already-set\n");
  const result = ensurePackagedCalendarEnv({
    envPath,
    env: { MICROSOFT_CALENDAR_CLIENT_ID: "other" },
  });
  assert.deepEqual(result, { ok: true, wrote: false });
  assert.equal(fs.readFileSync(envPath, "utf8"), "MICROSOFT_CALENDAR_CLIENT_ID=already-set\n");
});

test("a package without the client id fails and does not invent one", (t) => {
  const envPath = tempEnv(t);
  const result = ensurePackagedCalendarEnv({ envPath, env: {}, required: true });
  assert.equal(result.ok, false);
  assert.equal(result.missing, true);
  assert.equal(fs.existsSync(envPath), false);
});

test("a line break in the client id is refused", (t) => {
  const envPath = tempEnv(t);
  const result = ensurePackagedCalendarEnv({
    envPath,
    env: { MICROSOFT_CALENDAR_CLIENT_ID: "id\nOPENAI_API_KEY=nope" },
  });
  assert.deepEqual(result, { ok: false, reason: "unsafe" });
  assert.equal(fs.existsSync(envPath), false);
});

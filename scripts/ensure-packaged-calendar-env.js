#!/usr/bin/env node

// Release builds write MICROSOFT_CALENDAR_CLIENT_ID from the GitHub Actions
// secret into .env, and electron-builder copies that file to
// Contents/Resources/.env. A packaged app does not inherit the shell that
// built it. This does the same write for a local Mac package, without
// printing the value. The id is not in the repo; GitHub will not return a
// secret's value, so the build environment has to supply it.

const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const CLIENT_ID_KEY = "MICROSOFT_CALENDAR_CLIENT_ID";

function ensurePackagedCalendarEnv({ envPath, env = process.env, required = true }) {
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const parsed = dotenv.parse(existing);
  const fromFile = (parsed[CLIENT_ID_KEY] || "").trim();
  if (fromFile) {
    if (/[\r\n]/.test(fromFile)) {
      return { ok: false, reason: "unsafe" };
    }
    return { ok: true, wrote: false };
  }

  const fromEnv = (env[CLIENT_ID_KEY] || "").trim();
  if (!fromEnv) {
    return { ok: !required, wrote: false, missing: required };
  }
  if (/[\r\n\0]/.test(fromEnv)) {
    return { ok: false, reason: "unsafe" };
  }

  const withoutEmpty = existing
    .split(/\r?\n/)
    .filter((line) => !new RegExp(`^\\s*${CLIENT_ID_KEY}\\s*=`).test(line))
    .join("\n");
  const prefix =
    withoutEmpty.length === 0 || withoutEmpty.endsWith("\n") ? withoutEmpty : `${withoutEmpty}\n`;
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(envPath, `${prefix}${CLIENT_ID_KEY}=${fromEnv}\n`);
  return { ok: true, wrote: true };
}

function missingMessage() {
  return [
    "MICROSOFT_CALENDAR_CLIENT_ID is not set, so this package cannot refresh or reconnect Microsoft Calendar.",
    "Release builds append it to .env from the GitHub Actions secret of the same name before electron-builder.",
    "electron-builder then copies .env to the app resources (on macOS, Contents/Resources/.env).",
    "A local build has to do the same. Export the client id and rebuild. Do not commit it.",
    "",
    "  MICROSOFT_CALENDAR_CLIENT_ID='<Azure app client id>' npm run build:mac -- --arm64",
    "",
    "The value is the public client id of the Microsoft app registration (no client secret).",
    "GitHub cannot hand the secret back to a build. Copy it from the Azure portal or from a person who holds the Actions secret.",
    "npm run dev reads a gitignored .env in the repo root and does not need this step.",
  ].join("\n");
}

function main() {
  const envPath = path.join(__dirname, "..", ".env");
  const result = ensurePackagedCalendarEnv({ envPath, env: process.env, required: true });
  if (result.ok) return;
  if (result.reason === "unsafe") {
    console.error("MICROSOFT_CALENDAR_CLIENT_ID contains a line break and was not written.");
    process.exit(1);
  }
  console.error(missingMessage());
  process.exit(1);
}

module.exports = { CLIENT_ID_KEY, ensurePackagedCalendarEnv, missingMessage };

if (require.main === module) main();

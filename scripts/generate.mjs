// Writes src/generated/openapi.ts from openapi.json, the snapshot of the API document in the root of this repository.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const snapshot = "openapi.json";
if (!existsSync(root + snapshot)) {
  console.error("openapi.json is missing from the root of this repository.");
  process.exit(1);
}

const flags = ["--root-types", "--root-types-no-schema-prefix", "--empty-objects-unknown"];
const { status, error } = spawnSync("openapi-typescript", [snapshot, "-o", "src/generated/openapi.ts", ...flags], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (error) console.error(error.message);
process.exit(status ?? 1);

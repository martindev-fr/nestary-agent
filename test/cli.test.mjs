import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));

test("runs when started through a symlink, as npm installs the binary", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nestra-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const link = join(dir, "nestra-agent");
  await symlink(CLI, link);
  const output = execFileSync(process.execPath, [link, "--help"], { encoding: "utf8" });
  assert.match(output, /nestra-agent login/);
});

test("does not run when imported", async () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(CLI)}); console.log("imported");`], { encoding: "utf8" });
  assert.equal(output.trim(), "imported");
});

test("--version prints the package version", async () => {
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const output = execFileSync(process.execPath, [CLI, "--version"], { encoding: "utf8" });
  assert.equal(output.trim(), version);
});

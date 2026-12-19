import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ALLOWED = /^(src\/[a-z-]+\.mjs|LICENSE|README\.md|SECURITY\.md|package\.json)$/;
const [report] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8", shell: process.platform === "win32" }));
const unexpected = report.files.map((file) => file.path).filter((path) => !ALLOWED.test(path));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const problems = [
  ...unexpected.map((path) => `unexpected file in tarball: ${path}`),
  // The agent runs on customer workstations: no dependency and no install hook may slip in.
  ...["dependencies", "optionalDependencies", "peerDependencies"].filter((key) => Object.keys(pkg[key] ?? {}).length).map((key) => `${key} must stay empty`),
  ...["preinstall", "install", "postinstall", "prepare"].filter((key) => pkg.scripts?.[key]).map((key) => `install script not allowed: ${key}`),
];
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`Tarball OK: ${report.files.length} files, ${report.size} bytes`);

import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";

// Plain ESM without a build step: a syntax check of every source file is the lint gate.
for (const file of readdirSync("src").filter((name) => name.endsWith(".mjs")))
  execFileSync(process.execPath, ["--check", `src/${file}`], { stdio: "inherit" });

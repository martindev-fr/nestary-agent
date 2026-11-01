import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { AgentError } from "./errors.mjs";

const MAX_CONFIG_BYTES = 64 * 1024;
// A run never takes this long; an older lock was left by a crashed process.
const STALE_LOCK_MS = 10 * 60 * 1000;
const POSIX = process.platform !== "win32";

export function defaultConfigPath(env = process.env) {
  if (!POSIX && env.APPDATA) return join(env.APPDATA, "nestra", "agent.json");
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "nestra", "agent.json");
}

/** Refuses a credential file that another local user could read or replace. */
async function assertPrivate(path) {
  const info = await lstat(path);
  if (!info.isFile()) throw new AgentError("Config must be a regular file");
  if (info.size > MAX_CONFIG_BYTES) throw new AgentError("Config too large");
  if (!POSIX) return;
  if ((info.mode & 0o077) !== 0)
    throw new AgentError("Config must be private (chmod 600)");
  if (typeof process.getuid === "function" && info.uid !== process.getuid())
    throw new AgentError("Config must be owned by the current user");
}

export async function loadConfig(path) {
  try {
    await assertPrivate(path);
  } catch (error) {
    if (error.code === "ENOENT")
      throw new AgentError("No agent configuration; run nestra-agent login first");
    throw error;
  }
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new AgentError("Invalid agent configuration");
  }
}

/** Atomic replacement: a crash mid-write never leaves a truncated credential file. */
export async function saveConfig(path, config) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(config, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function acquireLock(lockPath) {
  try {
    return await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const age = Date.now() - (await stat(lockPath)).mtimeMs;
    if (age < STALE_LOCK_MS)
      throw new AgentError("Another agent run is in progress");
    await unlink(lockPath);
    return open(lockPath, "wx", 0o600);
  }
}

/** Serializes runs: two concurrent rotations would leave the file with a superseded credential. */
export async function withLock(path, operation) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lockPath = `${path}.lock`;
  const handle = await acquireLock(lockPath);
  try {
    return await operation();
  } finally {
    await handle.close();
    await unlink(lockPath).catch(() => {});
  }
}

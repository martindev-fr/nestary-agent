import { AgentError } from "./errors.mjs";

const MAX_SECRET_BYTES = 1024;

async function readPiped(stdin) {
  let text = "";
  for await (const chunk of stdin) {
    text += chunk;
    if (text.length > MAX_SECRET_BYTES) throw new AgentError("Credential too long");
  }
  return text.trim();
}

/** Reads from a terminal without echo, so the credential never appears on screen or in scrollback. */
function readHidden(stdin, stderr) {
  stderr.write("Paste the one-time device credential, then press Enter: ");
  return new Promise((resolvePromise, reject) => {
    let text = "";
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      stderr.write("\n");
      if (error) reject(error);
      else resolvePromise(text.trim());
    };
    const onData = (chunk) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new AgentError("Cancelled"));
        if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
        else text += char;
        if (text.length > MAX_SECRET_BYTES)
          return finish(new AgentError("Credential too long"));
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

/** Credentials come from stdin only: command arguments are visible to every local user via ps. */
export function readSecret(stdin = process.stdin, stderr = process.stderr) {
  return stdin.isTTY ? readHidden(stdin, stderr) : readPiped(stdin);
}

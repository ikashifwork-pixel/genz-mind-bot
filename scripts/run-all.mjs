/**
 * Run the web server and the Telegram bot together in one process tree.
 *
 * Cloud hosts usually give one web service per free plan, so we boot both
 * children from here. If either child dies unexpectedly it is restarted
 * with a short backoff (the platform itself stays healthy).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const children = new Map();
let shuttingDown = false;

function start(name, script) {
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: process.env,
    stdio: "inherit",
  });

  children.set(name, child);
  console.log(`[run-all] ${name} started (pid ${child.pid})`);

  child.on("exit", (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;
    console.error(`[run-all] ${name} exited (code=${code}, signal=${signal}) — restarting in 3s`);
    setTimeout(() => start(name, script), 3000);
  });
}

function stopAll() {
  shuttingDown = true;
  for (const child of children.values()) {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);

start("server", "server/index.js");
if (process.env.RUN_BOT !== "false" && process.env.BOT_TOKEN) {
  start("bot", "bot/bot.js");
} else {
  console.log("[run-all] BOT_TOKEN missing — bot not started");
}

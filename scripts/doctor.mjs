// Preflight: confirm the machine and keys are ready before anyone spends money.
import { spawnSync } from "node:child_process";
import { loadEnv, log } from "./lib/util.mjs";

loadEnv();
let problems = 0;

function check(name, ok, hint) {
  if (ok) log.ok(name);
  else {
    log.err(`${name}: ${hint}`);
    problems++;
  }
}

function bin(cmd) {
  const r = spawnSync(cmd, ["-version"], { encoding: "utf8" });
  return r.status === 0;
}

console.log("Ad Animator: doctor\n");

const [maj] = process.versions.node.split(".").map(Number);
check(`Node ${process.versions.node}`, maj >= 20, "need Node 20+; install from https://nodejs.org");
check("ffmpeg installed", bin("ffmpeg"), "install ffmpeg and add it to PATH (https://ffmpeg.org/download.html)");
check("ffprobe installed", bin("ffprobe"), "comes with ffmpeg; make sure the full build is on PATH");
check("FAL_KEY set", !!process.env.FAL_KEY, "add it to ad-animator/.env (get one at https://fal.ai/dashboard/keys)");
check("ELEVENLABS_API_KEY set", !!process.env.ELEVENLABS_API_KEY, "add it to ad-animator/.env (elevenlabs.io > API Keys)");

console.log("");
if (problems) {
  log.err(`${problems} issue(s) to fix before rendering.`);
  process.exit(1);
} else {
  log.ok("All good. Try: npm run dry-run -- projects/example/storyboard.json");
}

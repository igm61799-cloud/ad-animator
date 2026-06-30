// Orchestrator. Reads a storyboard.json the agent produced, then:
//   keyframe -> clip (per shot) -> voiceover -> music -> captions -> stitched mp4.
// Usage:
//   node scripts/run.mjs <storyboard.json>            full render
//   node scripts/run.mjs --dry-run <storyboard.json>  validate + cost estimate, no API calls
//
// Re-running resumes: any media that already exists in render/ is reused, not regenerated.
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadEnv, loadProviders, readJSON, writeJSON, ensureDir, exists, log,
} from "./lib/util.mjs";
import { genImage, genVideo, genVoice, genMusic } from "./lib/providers.mjs";
import { assemble, buildSrt } from "./lib/stitch.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const sbPath = args.find((a) => !a.startsWith("--"));
if (!sbPath) {
  log.err("Pass a storyboard: node scripts/run.mjs [--dry-run] projects/<name>/storyboard.json");
  process.exit(1);
}

loadEnv();
const prov = loadProviders();

const sb = await readJSON(sbPath);
const projDir = path.dirname(path.resolve(sbPath));
const renderDir = path.join(projDir, "render");
const workDir = path.join(projDir, "work");
await ensureDir(renderDir);

// ---- validate ----
const errs = [];
if (!Array.isArray(sb.shots) || !sb.shots.length) errs.push("storyboard has no shots[]");
const aspect = sb.aspect || "9:16";
const maxClips = Number(process.env.MAX_CLIPS || 12);
if (sb.shots && sb.shots.length > maxClips) {
  errs.push(`${sb.shots.length} shots exceeds MAX_CLIPS=${maxClips} (raise it in .env if intentional)`);
}
sb.shots?.forEach((s, i) => {
  if (!s.image_prompt) errs.push(`shot ${i + 1}: missing image_prompt`);
  if (!s.motion_prompt) errs.push(`shot ${i + 1}: missing motion_prompt`);
  if (![5, 10].includes(s.duration)) errs.push(`shot ${i + 1}: duration must be 5 or 10 (got ${s.duration})`);
});
const productPath = sb.product_image ? path.resolve(projDir, sb.product_image) : null;
if (productPath && !exists(productPath)) errs.push(`product_image not found: ${sb.product_image}`);
if (errs.length) {
  errs.forEach((e) => log.err(e));
  process.exit(1);
}

// ---- cost estimate ----
const totalSec = sb.shots.reduce((a, s) => a + s.duration, 0);
const imgCost = sb.shots.length * prov.image.est_usd_per_image;
const vidCost = sb.shots.reduce(
  (a, s) => a + (s.duration === 10 ? prov.video.est_usd_per_10s : prov.video.est_usd_per_5s), 0
);
const voChars = sb.shots.reduce((a, s) => a + (s.vo?.length || 0), 0);
const voCost = (voChars / 1000) * prov.voice.est_usd_per_1k_chars;
const musCost = sb.music ? prov.music.est_usd_per_track : 0;
const est = imgCost + vidCost + voCost + musCost;

console.log(`\nAd Animator: ${sb.project || path.basename(projDir)}`);
console.log(`  platform : ${sb.platform || "?"}   style: ${sb.style || "?"}   aspect: ${aspect}`);
console.log(`  shots    : ${sb.shots.length}   total length: ~${totalSec}s`);
console.log(`  est. cost: ~$${est.toFixed(2)}  (img $${imgCost.toFixed(2)} + video $${vidCost.toFixed(2)} + voice $${voCost.toFixed(2)} + music $${musCost.toFixed(2)})`);
console.log(`  note     : estimate only; real cost depends on your provider pricing.\n`);

if (dryRun) {
  log.ok("Dry run only. No API calls made. Re-run without --dry-run to render.");
  process.exit(0);
}

// ---- render ----
const stitchShots = [];
for (let i = 0; i < sb.shots.length; i++) {
  const s = sb.shots[i];
  const tag = String(i + 1).padStart(2, "0");
  log.step(`shot ${tag}/${sb.shots.length}`);

  const imgPath = path.join(renderDir, `frame_${tag}.png`);
  if (exists(imgPath)) log.info("keyframe cached");
  else await genImage({ prompt: s.image_prompt, productImagePath: s.lock_product === false ? null : productPath, outPath: imgPath });

  const clipPath = path.join(renderDir, `clip_${tag}.mp4`);
  if (exists(clipPath)) log.info("clip cached");
  else await genVideo({ prompt: s.motion_prompt, imagePath: imgPath, duration: s.duration, aspect, negativePrompt: s.negative_prompt, outPath: clipPath });

  let voPath = null, words = [];
  if (s.vo && s.vo.trim()) {
    voPath = path.join(renderDir, `vo_${tag}.mp3`);
    const wordsPath = path.join(renderDir, `vo_${tag}.words.json`);
    if (exists(voPath) && exists(wordsPath)) {
      words = await readJSON(wordsPath);
      log.info("voiceover cached");
    } else {
      const r = await genVoice({ text: s.vo, voiceId: sb.voice?.voice_id, outPath: voPath });
      words = r.words;
      await writeJSON(wordsPath, words);
    }
  }
  stitchShots.push({ clipPath, duration: s.duration, voPath, words });
}

// music (optional)
let musicPath = null;
if (sb.music?.prompt) {
  musicPath = path.join(renderDir, "music.mp3");
  if (exists(musicPath)) log.info("music cached");
  else await genMusic({ prompt: sb.music.prompt, durationSec: totalSec, outPath: musicPath });
}

// captions
await ensureDir(workDir);
if (stitchShots.some((s) => s.words?.length)) {
  const n = buildSrt(stitchShots, path.join(workDir, "captions.srt"));
  log.ok(`captions: ${n} cues`);
}

// final assemble
const outPath = path.join(renderDir, `${sb.project || "ad"}_final.mp4`);
assemble({ shots: stitchShots, musicPath, aspect, fps: sb.fps || 30, outPath, workDir });

log.ok(`Done -> ${path.relative(process.cwd(), outPath)}`);
console.log(`\nDrop it on Meta / TikTok / Reels / Shorts. Re-run anytime; cached media is reused.`);

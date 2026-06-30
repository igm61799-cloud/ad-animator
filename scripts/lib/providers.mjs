// Provider clients: fal.ai (image, image-to-video, music) and ElevenLabs (voice).
// All model ids come from config/providers.json so users can swap models without editing code.
import fsp from "node:fs/promises";
import { requireEnv, loadProviders, fileToDataUri, download, sleep, log } from "./util.mjs";

const FAL_BASE = "https://queue.fal.run";

// ---- fal.ai queue: submit a job, poll until done, return the output JSON ----
async function falRun(modelId, input) {
  const key = requireEnv("FAL_KEY");
  const headers = { Authorization: `Key ${key}`, "Content-Type": "application/json" };

  const submit = await fetch(`${FAL_BASE}/${modelId}`, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  if (!submit.ok) throw new Error(`fal submit ${submit.status}: ${await submit.text()}`);
  const job = await submit.json();
  const statusUrl = job.status_url;
  const responseUrl = job.response_url;
  if (!statusUrl || !responseUrl) {
    // Some models answer synchronously.
    return job;
  }

  // Poll. Video can take a couple of minutes; cap at ~10 min.
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await sleep(3000);
    const st = await (await fetch(statusUrl, { headers })).json();
    if (st.status === "COMPLETED") break;
    if (st.status === "FAILED" || st.status === "ERROR") {
      throw new Error(`fal job failed: ${JSON.stringify(st).slice(0, 500)}`);
    }
  }
  const out = await fetch(responseUrl, { headers });
  if (!out.ok) throw new Error(`fal result ${out.status}: ${await out.text()}`);
  return out.json();
}

// Pull the first url that looks like media out of an arbitrary fal response.
function firstMediaUrl(obj) {
  const hits = [];
  const walk = (v) => {
    if (!v) return;
    if (typeof v === "string" && /^https?:\/\//.test(v) && /\.(png|jpe?g|webp|mp4|webm|mp3|wav|m4a)(\?|$)/i.test(v)) hits.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(obj);
  if (!hits.length) throw new Error(`no media url in response: ${JSON.stringify(obj).slice(0, 400)}`);
  return hits[0];
}

// ---- IMAGE: text(+product reference) -> keyframe ----
// When a product image is supplied we use the editing model so the real product stays locked in.
export async function genImage({ prompt, productImagePath, outPath }) {
  const cfg = loadProviders().image;
  let modelId, input;
  if (productImagePath) {
    modelId = cfg.model_with_product;
    input = { prompt, image_urls: [fileToDataUri(productImagePath)] };
  } else {
    modelId = cfg.model_no_product;
    input = { prompt, image_size: "portrait_16_9" };
  }
  log.info(`image via ${modelId}`);
  const res = await falRun(modelId, input);
  return download(firstMediaUrl(res), outPath);
}

// ---- VIDEO: keyframe image -> animated clip ----
export async function genVideo({ prompt, imagePath, duration, aspect, negativePrompt, outPath }) {
  const cfg = loadProviders().video;
  const dur = cfg.allowed_durations.includes(duration) ? duration : 5;
  const input = {
    prompt,
    image_url: fileToDataUri(imagePath),
    duration: String(dur),
    aspect_ratio: aspect || "9:16",
    negative_prompt: negativePrompt || "blur, distort, low quality, watermark, text artifacts",
  };
  log.info(`video via ${cfg.model} (${dur}s)`);
  const res = await falRun(cfg.model, input);
  return download(firstMediaUrl(res), outPath);
}

// ---- MUSIC: prompt -> background bed ----
export async function genMusic({ prompt, durationSec, outPath }) {
  const cfg = loadProviders().music;
  const input = { prompt, duration: Math.max(10, Math.ceil(durationSec)) };
  log.info(`music via ${cfg.model}`);
  const res = await falRun(cfg.model, input);
  return download(firstMediaUrl(res), outPath);
}

// ---- VOICE: text -> mp3 + word timings (for captions) ----
// Returns { audioPath, words:[{word,start,end}] } using ElevenLabs char-level alignment.
export async function genVoice({ text, voiceId, outPath }) {
  const key = requireEnv("ELEVENLABS_API_KEY");
  const cfg = loadProviders().voice;
  const vid = voiceId || process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${vid}/with-timestamps`, {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: cfg.model_id, output_format: "mp3_44100_128" }),
  });
  if (!res.ok) throw new Error(`elevenlabs ${res.status}: ${await res.text()}`);
  const data = await res.json();
  await fsp.writeFile(outPath, Buffer.from(data.audio_base64, "base64"));

  const words = charsToWords(data.alignment || data.normalized_alignment);
  return { audioPath: outPath, words };
}

// Collapse ElevenLabs char-level timings into word-level timings.
function charsToWords(al) {
  if (!al) return [];
  const chars = al.characters;
  const starts = al.character_start_times_seconds;
  const ends = al.character_end_times_seconds;
  const words = [];
  let cur = null;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/\s/.test(ch)) {
      if (cur) { words.push(cur); cur = null; }
    } else {
      if (!cur) cur = { word: "", start: starts[i], end: ends[i] };
      cur.word += ch;
      cur.end = ends[i];
    }
  }
  if (cur) words.push(cur);
  return words;
}

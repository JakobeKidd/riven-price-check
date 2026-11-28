// Downloads Warframe's weekly PC riven feed and writes the compact file the page reads.
//
//   node build.mjs <output-folder>                      download the live feed
//   node build.mjs <output-folder> --input feed.json    use a saved copy instead
//
// Exits with an error if the feed cannot be fetched or looks wrong, so a bad
// download never replaces the last good site.

import { mkdir, readFile, writeFile } from "node:fs/promises";

const FEED_URL = "https://www-static.warframe.com/repos/weeklyRivensPC.json";
const MIN_ROWS = 200; // the feed has had roughly 800 weapon rows; far fewer means something broke
const TYPE_CODES = { Archgun: "A", Kitgun: "K", Melee: "M", Pistol: "P", Rifle: "R", Shotgun: "S", Zaw: "Z" };

function parseFeed(text) {
  try {
    return JSON.parse(text);
  } catch {
    /* fall through */
  }
  // Tolerate JavaScript-style objects (unquoted keys, single quotes).
  const fixed = text.replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":').replace(/'/g, '"');
  return JSON.parse(fixed);
}

function convert(feed) {
  if (!Array.isArray(feed)) throw new Error("The feed is not a list of records.");
  const rows = new Map();
  let unknownType = 0;
  for (const o of feed) {
    // Category-level rows (e.g. "Rifle Riven Mod" with no weapon) are skipped.
    if (!o || typeof o !== "object" || !o.compatibility) continue;
    const code = TYPE_CODES[String(o.itemType || "").split(" ")[0]];
    if (!code) {
      unknownType++;
      continue;
    }
    const nums = [o.avg, o.stddev, o.min, o.max, o.pop, o.median].map(Number);
    if (nums.some((n) => !Number.isFinite(n))) continue;
    const rerolled = o.rerolled ? 1 : 0;
    // Row layout: type, weapon, rerolled, avg, stddev, min, max, pop, median
    rows.set(`${o.compatibility}|${rerolled}`, [code, String(o.compatibility), rerolled, ...nums]);
  }
  return { rows: [...rows.values()], unknownType };
}

async function download() {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(FEED_URL, { headers: { "User-Agent": "riven-price-check (GitHub Actions)" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { text: await res.text(), modified: res.headers.get("last-modified") };
    } catch (e) {
      lastError = e;
      console.error(`Download attempt ${attempt} failed: ${e.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
  throw lastError;
}

async function main() {
  const args = process.argv.slice(2);
  const outDir = args[0];
  if (!outDir) throw new Error("Usage: node build.mjs <output-folder> [--input feed.json]");
  const inputIdx = args.indexOf("--input");

  let text;
  let modified = null;
  if (inputIdx !== -1) {
    text = await readFile(args[inputIdx + 1], "utf8");
  } else {
    ({ text, modified } = await download());
  }

  const { rows, unknownType } = convert(parseFeed(text));
  if (rows.length < MIN_ROWS) {
    throw new Error(`Only ${rows.length} weapon rows found (expected at least ${MIN_ROWS}). Not publishing.`);
  }
  if (unknownType > 0) console.warn(`Skipped ${unknownType} rows with an unrecognised riven type.`);

  let sourceModified = null;
  if (modified && !Number.isNaN(Date.parse(modified))) sourceModified = new Date(modified).toISOString();

  const head = JSON.stringify({ updated: new Date().toISOString(), sourceModified });
  const body = `${head.slice(0, -1)},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`;

  await mkdir(outDir, { recursive: true });
  await writeFile(`${outDir}/rivens.json`, body);
  console.log(`Wrote ${rows.length} rows to ${outDir}/rivens.json`);
}

main().catch((e) => {
  console.error(`Build failed: ${e.message}`);
  process.exit(1);
});

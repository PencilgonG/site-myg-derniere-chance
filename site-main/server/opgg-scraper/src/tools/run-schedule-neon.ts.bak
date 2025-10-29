// server/opgg-scraper/src/tools/run-schedule-neon.ts
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import pg from "pg";

type Row = {
  display_name: string | null;
  username: string | null;
  region: string | null;
  opgg: string | null;
};

type ScrapeOutput = {
  source: "opgg";
  profile: { region: string; query: string; resolvedUrl: string };
  ranked_solo: null | {
    tier?: string;
    division?: string;
    lp?: number;
    wins?: number;
    losses?: number;
    winrate?: number;
    season_label?: string;
  };
  top_champions: Array<{
    champion?: { slug?: string; name?: string };
    games?: number;
    wins?: number;
    losses?: number;
    winrate?: number;
  }>;
  attribution: { name: string; url: string };
  errors: string[];
  fetched_at: string;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// chemins
const ROOT = path.resolve(__dirname, "..", "..");
const DATA_DIR = path.join(ROOT, "data");
const PUBLIC_DIR = path.resolve(ROOT, "../../public/data/opgg");

// env
const ENV = process.env;
const DATABASE_URL = ENV.DATABASE_URL || "";
const USER_AGENT = ENV.USER_AGENT || "Mozilla/5.0";
const MAX_RPS = ENV.OPGG_MAX_RPS || "0.08";
const OPGG_REGION_DEFAULT = (ENV.OPGG_DEFAULT_REGION || "euw").toLowerCase();
const SYNC_TO_PUBLIC = (ENV.SYNC_TO_PUBLIC ?? "true").toLowerCase() !== "false";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const slugify = (s: string) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\-]+/g, "-")
    .replace(/\-+/g, "-")
    .toLowerCase()
    .trim();

function log(msg: string) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

async function ensureDir(p: string) {
  await fs.mkdir(p, { recursive: true });
}

async function writeJsonPretty(dest: string, data: unknown) {
  await ensureDir(path.dirname(dest));
  await fs.writeFile(dest, JSON.stringify(data, null, 2), "utf8");
}

async function copyFileToPublic(localPath: string, publicFileName: string) {
  if (!SYNC_TO_PUBLIC) return;
  await ensureDir(PUBLIC_DIR);
  const dst = path.join(PUBLIC_DIR, publicFileName);
  const buf = await fs.readFile(localPath);
  await fs.writeFile(dst, buf);
  log(`📤 Copié vers public: ${dst}`);
}

/** Extrait prudemment le plus grand bloc JSON équilibré des accolades dans un texte. */
function extractJsonBlock(text: string): string | null {
  // Cherche le premier '{', puis lit jusqu'à équilibrage complet
  const start = text.indexOf("{");
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }

    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") depth++;
    if (ch === "}") depth--;

    if (depth === 0) {
      return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Déduit region + "GameName#Tag" à partir d'une URL OP.GG.
 * Ex: https://op.gg/fr/lol/summoners/euw/Thx%20for%20tutorial-thank
 *  → region: "euw"
 *  → query:  "Thx for tutorial#thank"
 */
function deriveFromOpggUrl(opggUrl: string | null | undefined): { region?: string; query?: string } {
  if (!opggUrl) return {};
  try {
    const u = new URL(opggUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.findIndex(p => p.toLowerCase() === "summoners");
    if (idx >= 0 && parts[idx + 1] && parts[idx + 2]) {
      const region = parts[idx + 1].toLowerCase();
      const last = parts[idx + 2];
      const decoded = decodeURIComponent(last);
      const lastDash = decoded.lastIndexOf("-");
      if (lastDash > 0 && lastDash < decoded.length - 1) {
        const name = decoded.slice(0, lastDash);
        const tag = decoded.slice(lastDash + 1);
        const query = `${name}#${tag}`;
        return { region, query };
      }
    }
    return {};
  } catch {
    return {};
  }
}

async function readPlayersFromNeon(): Promise<
  { name: string; region: string; opggUrl: string | null; riotQuery?: string }[]
> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  const res = await client.query<Row>("SELECT * FROM myg_profiles_view");
  await client.end();

  const arr: { name: string; region: string; opggUrl: string | null; riotQuery?: string }[] = [];
  for (const r of res.rows) {
    const name = (r.display_name ?? r.username ?? "").trim();
    if (!name) continue;

    const fromUrl = deriveFromOpggUrl(r.opgg);
    const region = (fromUrl.region ?? r.region ?? OPGG_REGION_DEFAULT).toLowerCase();
    const riotQuery = fromUrl.query;

    arr.push({ name, region, opggUrl: r.opgg, riotQuery });
  }
  return arr;
}

/** Lance le scraper CLI et récupère le JSON du stdout, même si des logs entourent la sortie. */
function runScraperSubprocess(query: string, region: string, saveName: string): Promise<{ ok: boolean; jsonPath?: string; stdoutPath?: string; }> {
  return new Promise(async (resolve) => {
    const outFile = path.join(DATA_DIR, `${slugify(saveName)}.json`);
    const tmpStdout = path.join(DATA_DIR, `${slugify(saveName)}.stdout.txt`);

    await ensureDir(DATA_DIR);

    // ...
const args = [
  path.join(ROOT, "index.js"),
  query,
  "--region", region,
  "--timeout", "60000",
  "--max-rps", MAX_RPS,
  "--quiet"                  // <— AJOUT : force JSON-only
  // pas de --no-headless / --proxy ici, tu peux les remettre si tu veux
];
// ...

    const child = spawn("node", args, {
      env: { ...process.env, USER_AGENT },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutBuf = "";

    child.stdout.on("data", (chunk) => { stdoutBuf += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stdoutBuf += chunk.toString(); });

    child.on("close", async () => {
      let parsed: ScrapeOutput | null = null;
      const jsonBlock = extractJsonBlock(stdoutBuf);
      if (jsonBlock) {
        try {
          parsed = JSON.parse(jsonBlock) as ScrapeOutput;
        } catch {
          parsed = null;
        }
      }

      if (parsed) {
        await writeJsonPretty(outFile, parsed);
        log(`💾 ${saveName} → sauvegardé (${outFile})`);
        try {
          await copyFileToPublic(outFile, `${slugify(saveName)}.json`);
        } catch {
          log(`⚠️ Copie vers public échouée pour ${saveName}`);
        }
        resolve({ ok: true, jsonPath: outFile });
      } else {
        await fs.writeFile(tmpStdout, stdoutBuf, "utf8");
        log(`⚠️ JSON invalide pour ${saveName} (stdout sauvegardé)`);
        resolve({ ok: false, stdoutPath: tmpStdout });
      }
    });
  });
}

async function main() {
  try {
    log("🔌 Connexion Neon...");
    const players = await readPlayersFromNeon();
    log(`📋 ${players.length} joueurs trouvés dans myg_profiles_view.`);

    let okCount = 0;
    let koCount = 0;

    for (const p of players) {
      const query = p.riotQuery ?? `${p.name}#${p.region.toUpperCase()}`;
      const region = p.region || OPGG_REGION_DEFAULT;

      log(`🧠 Scraping: ${p.name} → query="${query}" • region=${region.toUpperCase()}`);
      const res = await runScraperSubprocess(query, region, p.name);
      if (res.ok) okCount++; else koCount++;

      await sleep(1200);
    }

    log(`🏁 Terminé. OK: ${okCount} • KO: ${koCount}${SYNC_TO_PUBLIC ? " • (copie auto vers /public/data/opgg activée)" : ""}`);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    log(`💥 ERREUR: ${msg}`);
    process.exit(1);
  }
}

main();
// injected handlers
process.on("unhandledRejection", (e:any) => { console.error("[unhandledRejection]", e); });
process.on("uncaughtException", (e:any) => { console.error("[uncaughtException]", e); });

// server/opgg-scraper/src/index.ts
import { argv, exit, env } from "node:process";
import pino from "pino";

// ---- CLI parsing ----
type CliOptions = {
  region: string;
  timeout: number;
  maxRps: number;
  noHeadless: boolean;
  proxy?: string;
  quiet: boolean;
};

function parseArgs(args: string[]): { query: string; opts: CliOptions } {
  const out: CliOptions = {
    region: (env.OPGG_DEFAULT_REGION || "euw").toLowerCase(),
    timeout: 45000,
    maxRps: Number(env.OPGG_MAX_RPS || 0.5),
    noHeadless: false,
    proxy: env.HTTP_PROXY,
    quiet: false,
  };

  let query = "";
  for (let i = 2; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (!a.startsWith("--") && !query) {
      query = a;
      continue;
    }
    if (a === "--region") out.region = String(args[++i] || out.region).toLowerCase();
    else if (a === "--timeout") out.timeout = Number(args[++i] || out.timeout) || out.timeout;
    else if (a === "--max-rps") out.maxRps = Number(args[++i] || out.maxRps) || out.maxRps;
    else if (a === "--no-headless") out.noHeadless = true;
    else if (a === "--proxy") out.proxy = String(args[++i] || out.proxy);
    else if (a === "--quiet") out.quiet = true;
  }

  if (!query) {
    console.error('Usage: node dist/index.js "GameName#TAG" --region euw [--timeout ms] [--max-rps n] [--no-headless] [--proxy url] [--quiet]');
    exit(2);
  }
  return { query, opts: out };
}

const { query, opts } = parseArgs(argv);

// ---- Logger (silence si --quiet) ----
const logger = pino(opts.quiet ? { enabled: false } : { level: "info" });

// ---- Imports dynamiques (évite conflits de types) ----
async function getConnector() {
  // import dynamique tolérant
  // (le module exporte un *named export* opggConnector)
  const mod: any = await import("./connector/opgg.js");
  const fn = mod.opggConnector;
  if (typeof fn !== "function") {
    throw new Error("Named export opggConnector introuvable dans ./connector/opgg.js");
  }
  return fn as (opts:any)=>Promise<any>;
}

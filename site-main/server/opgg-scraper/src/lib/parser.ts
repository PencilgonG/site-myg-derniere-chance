import { logger } from "./log.js";

export type Parsed = {
  rankedSolo?: {
    tier?: string;
    division?: string;
    lp?: number;
    wins?: number;
    losses?: number;
    winrate?: number;
    season_label?: string;
  };
  topChampions?: Array<{
    champion: { slug: string; name: string };
    games: number; wins?: number; losses?: number; winrate?: number;
  }>;
};

export async function parseOpgg(input: { url: string; body: string; source: string; dom?: string }): Promise<Parsed | null> {
  const inj = extractInjectedNext(input.body);
  if (inj) {
    const p = parseFromNext(inj);
    if (p) { logger.info({ from: "next_data_injected" }, "parse_success"); return p; }
  }

  const nextData = extractNextData(input.body);
  if (nextData) {
    const parsed = parseFromNext(nextData);
    if (parsed) { logger.info({ from: "next_data" }, "parse_success"); return parsed; }
  }

  const htmlParsed = parseFromHtml(input.body);
  if (htmlParsed) { logger.info({ from: "html" }, "parse_success"); return htmlParsed; }

  if (input.dom) {
    const domParsed = parseFromHtml(input.dom);
    if (domParsed) { logger.info({ from: "dom" }, "parse_success"); return domParsed; }
  }
  return null;
}

function extractInjectedNext(body: string): any | null {
  const m = body.match(/<!--__EXTRACTED_NEXT_DATA__:(.*?)-->/s);
  if (!m) return null;
  try { return JSON.parse(decodeURIComponent(m[1])); } catch { return null; }
}

function extractNextData(body: string): any | null {
  const m = body.match(/id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// === JSON → structures ===
function parseFromNext(nd: any): Parsed | null {
  const raw = JSON.stringify(nd);

  // Ranked solo (générique)
  const tierMatch = raw.match(/"tier":"(CHALLENGER|GRANDMASTER|MASTER|DIAMOND|EMERALD|PLATINUM|GOLD|SILVER|BRONZE|IRON)"/i);
  const divMatch  = raw.match(/"division":"?([IVX]+)"?/);
  const lpMatch   = raw.match(/"leaguePoints":(\d{1,3})/);

  // wins/losses proches du block RANKED_SOLO si possible
  let winsMatch: RegExpMatchArray | null = null;
  let lossesMatch: RegExpMatchArray | null = null;
  const soloBlock = raw.match(/RANKED_SOLO[\s\S]{0,1000}?{[\s\S]*?}/);
  if (soloBlock) {
    winsMatch   = soloBlock[0].match(/"wins":(\d{1,4})/);
    lossesMatch = soloBlock[0].match(/"losses":(\d{1,4})/);
  }
  winsMatch   ||= raw.match(/"wins":(\d{1,4})/);
  lossesMatch ||= raw.match(/"losses":(\d{1,4})/);

  const seasonLabel = (raw.match(/"seasonDisplay":\s*"(.*?)"/) || raw.match(/"seasonLabel":\s*"(.*?)"/))?.[1];

  const rankedSolo = tierMatch ? {
    tier: tierMatch[1].toUpperCase(),
    division: divMatch?.[1],
    lp: lpMatch ? Number(lpMatch[1]) : undefined,
    wins: winsMatch ? Number(winsMatch[1]) : undefined,
    losses: lossesMatch ? Number(lossesMatch[1]) : undefined,
    winrate: winsMatch && lossesMatch ? (Number(winsMatch[1]) / (Number(winsMatch[1]) + Number(lossesMatch[1]))) * 100 : undefined,
    season_label: seasonLabel
  } : undefined;

  const champs: Parsed["topChampions"] = [];
  const mostChampsArr =
    tryParseArray(raw, /"mostChamps":\s*(\[[^\]]+\])/) ||
    tryParseArray(raw, /"mostPlayed":\s*(\[[^\]]+\])/) ||
    tryParseArray(raw, /"mostPlayedChamps":\s*(\[[^\]]+\])/);

  if (mostChampsArr) {
    for (const c of mostChampsArr.slice(0, 5)) {
      const name = c.name || c.championName || c.champion?.name;
      const slug = c.key || c.id || String(name || "").toLowerCase().replace(/\s+/g, "-");
      const games = c.games || c.play || c.matchCount || 0;
      const wins = c.wins ?? c.win ?? c.w ?? undefined;
      const losses = c.losses ?? (games && wins != null ? games - wins : undefined);
      const wr = c.winRate ?? (wins != null && games ? (wins / games) * 100 : undefined);
      if (name && games) {
        champs.push({
          champion: { slug: String(slug), name: String(name) },
          games: Number(games),
          wins: wins != null ? Number(wins) : undefined,
          losses: losses != null ? Number(losses) : undefined,
          winrate: wr != null ? Number(wr) : undefined,
        });
      }
    }
  }

  if (!rankedSolo && champs.length === 0) return null;
  return { rankedSolo, topChampions: champs.slice(0, 5) };
}

function tryParseArray(raw: string, re: RegExp): any[] | null {
  const m = raw.match(re);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// === HTML → fallback ===
function parseFromHtml(html: string): Parsed | null {
  if (/(Just a moment|Attention Required|captcha|cloudflare)/i.test(html)) return null;

  const rankedBlock = findSection(html, /(Ranked Solo|Solo Queue|Solo\/Duo)/i, 6000);
  let rankedSolo: Parsed["rankedSolo"] | undefined;

  if (rankedBlock) {
    const tier = (rankedBlock.match(/(CHALLENGER|GRANDMASTER|MASTER|DIAMOND|EMERALD|PLATINUM|GOLD|SILVER|BRONZE|IRON)/i)?.[1] || "").toUpperCase();
    const division = rankedBlock.match(/\b(I{1,4}|V|IV|III|II)\b/)?.[1];
    const lp = rankedBlock.match(/(\d{1,3})\s*LP/i)?.[1];
    const w = rankedBlock.match(/(\d{1,4})\s*W\b/i)?.[1];
    const l = rankedBlock.match(/(\d{1,4})\s*L\b/i)?.[1];
    const wr = rankedBlock.match(/(\d{1,3}\.?\d*)\s*%/i)?.[1];
    const season = rankedBlock.match(/(Split\s*[^<>\n]+|Season\s*[^<>\n]+)/i)?.[1];

    rankedSolo = {
      tier: tier || undefined,
      division,
      lp: lp ? Number(lp) : undefined,
      wins: w ? Number(w) : undefined,
      losses: l ? Number(l) : undefined,
      winrate: wr ? Number(wr) : (w && l ? (Number(w) / (Number(w) + Number(l))) * 100 : undefined),
      season_label: season,
    };
  }

  const champsBlock = findSection(html, /(Most Played|Top Champions|Most Played Champions)/i, 15000);
  const champs: Parsed["topChampions"] = [];

  if (champsBlock) {
    const cardRegex =
      /alt="([^"]+)"[^>]*>[\s\S]{0,400}?(?:(\d{1,3})\s*Games?)[\s\S]{0,200}?(?:(\d{1,3})\s*W)?[\s\S]{0,120}?(?:(\d{1,3})\s*L)?[\s\S]{0,120}?(?:(\d{1,3}\.?\d*)\s*%)/gi;
    let m: RegExpExecArray | null;
    while ((m = cardRegex.exec(champsBlock))) {
      const name = m[1];
      const games = Number(m[2] || 0);
      const wins = m[3] ? Number(m[3]) : undefined;
      const losses = m[4] ? Number(m[4]) : undefined;
      const winrate =
        m[5] ? Number(m[5]) : wins != null && games ? (wins / games) * 100 : undefined;
      if (name && games) {
        const slug = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/gi, "-")
          .replace(/^-|-$/g, "");
        champs.push({ champion: { slug, name }, games, wins, losses, winrate });
      }
    }
  }

  if (!rankedSolo && champs.length === 0) return null;
  return { rankedSolo, topChampions: champs.slice(0, 5) };
}

function findSection(html: string, anchor: RegExp, span: number): string | null {
  const m = html.match(anchor);
  if (!m || m.index == null) return null;
  const i = m.index;
  return html.slice(Math.max(0, i - 300), i + span);
}

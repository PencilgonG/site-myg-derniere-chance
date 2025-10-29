export type Normalized = {
  source: "opgg";
  profile: { region: string; query: string; resolvedUrl: string };
  ranked_solo: {
    tier?: string; division?: string; lp?: number;
    wins?: number; losses?: number; winrate?: number; season_label?: string;
  } | null;
  top_champions: Array<{
    champion: { slug: string; name: string };
    games: number; wins?: number; losses?: number; winrate?: number;
  }>;
  attribution: { name: string; url: string };
  errors: string[];
  fetched_at: string;
  logs?: any;
};

export function normalizeOutput(input: {
  region: string;
  query: string;
  resolvedUrl: string;
  raw: any;
  errors: string[];
}): Normalized {
  const ranked = input.raw?.rankedSolo || null;
  const champs = (input.raw?.topChampions || []).slice(0, 3);
  return {
    source: "opgg",
    profile: { region: input.region, query: input.query, resolvedUrl: input.resolvedUrl },
    ranked_solo: ranked
      ? {
          tier: ranked.tier,
          division: ranked.division,
          lp: ranked.lp,
          wins: ranked.wins,
          losses: ranked.losses,
          winrate: ranked.winrate != null ? round2(ranked.winrate) : undefined,
          season_label: ranked.season_label
        }
      : null,
    top_champions: champs.map((c: any) => ({
      champion: { slug: c.champion.slug, name: c.champion.name },
      games: c.games,
      wins: c.wins,
      losses: c.losses,
      winrate: c.winrate != null ? round2(c.winrate) : undefined
    })),
    attribution: { name: "OP.GG", url: "https://op.gg" },
    errors: input.errors,
    fetched_at: new Date().toISOString()
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

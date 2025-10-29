export function normalizeOutput(input) {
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
        top_champions: champs.map((c) => ({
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
const round2 = (n) => Math.round(n * 100) / 100;

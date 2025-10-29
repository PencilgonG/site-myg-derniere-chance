// server/opgg-scraper/src/connector/opgg.ts
import { chromium } from "playwright";
// ---------- helpers ----------
function nameTagToPath(q) {
    // "Thx for tutorial#thank" -> "Thx%20for%20tutorial-thank"
    const [name, tag] = String(q).split("#");
    const path = tag ? `${name}-${tag}` : name;
    return encodeURIComponent(path.trim());
}
function pickUA() {
    return (process.env.USER_AGENT ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36");
}
// très permissif: arrondit WR si wins/losses
function calcWR(r) {
    if (!r)
        return undefined;
    if (typeof r.winrate === "number")
        return r.winrate;
    const w = r.wins ?? 0, l = r.losses ?? 0;
    const t = w + l;
    return t > 0 ? +(100 * (w / t)).toFixed(1) : undefined;
}
// ---------- extraction depuis __NEXT_DATA__ ----------
function extractFromNextData(nextData) {
    // OP.GG est en Next.js : on tente plusieurs chemins connus
    // On ne "fige" pas le schéma: on scanne récursivement des clés évoquant le ranked/champions
    // pour rester robuste aux updates.
    let ranked = null;
    const champs = [];
    // parcours large
    const queue = [nextData];
    while (queue.length) {
        const cur = queue.shift();
        if (!cur || typeof cur !== "object")
            continue;
        // cas fréquents (peuvent évoluer)
        if (cur.queueType === "RANKED_SOLO_5x5") {
            ranked = {
                tier: cur.tier ?? cur.tierName ?? cur.tierRank ?? cur.tierRankShort,
                division: cur.division ?? cur.rank ?? cur.tierDivision,
                lp: cur.lp ?? cur.leaguePoints ?? cur.lpPoints,
                wins: cur.wins,
                losses: cur.losses,
            };
        }
        // liste de champions joués
        if (Array.isArray(cur.topChampions) || Array.isArray(cur.mostChampions) || Array.isArray(cur.champions)) {
            const arr = cur.topChampions || cur.mostChampions || cur.champions || [];
            for (const c of arr) {
                const name = c?.name || c?.championName || c?.champion?.name;
                const slug = c?.slug || c?.championSlug || c?.champion?.slug;
                const games = c?.games ?? c?.play ?? c?.matchCount;
                const wins = c?.wins;
                const losses = c?.losses;
                const winrate = typeof c?.winRate === "number" ? c.winRate : undefined;
                champs.push({
                    champion: { name, slug },
                    games,
                    wins,
                    losses,
                    winrate,
                });
            }
        }
        for (const k in cur) {
            if (cur[k] && typeof cur[k] === "object")
                queue.push(cur[k]);
        }
    }
    // calcule WR si manquante
    if (ranked) {
        ranked.winrate = calcWR(ranked);
    }
    // complète WR des champions si manquante
    for (const c of champs) {
        c.winrate = calcWR(c) ?? c.winrate;
    }
    return { ranked: ranked ?? null, champs };
}
// ---------- extraction fallback depuis le DOM ----------
async function extractFromDOM(page) {
    return await page.evaluate(() => {
        const out = { ranked: null, champs: [] };
        // essaie de trouver des éléments textuels visibles (fallback quand __NEXT_DATA__ indispo)
        const tierNode = document.querySelector('[data-summoner-tier], [data-summoner-rank], [class*="TierRank"]');
        const lpNode = document.querySelector('[data-lp], [class*="LeaguePoints"]');
        let wins = 0, losses = 0;
        // cherche wins/losses
        const wl = document.querySelector('[data-wins], [data-losses], [class*="WinLose"]');
        if (wl) {
            const t = wl.textContent || "";
            const mW = t.match(/(\d+)\s*w/i);
            const mL = t.match(/(\d+)\s*l/i);
            wins = mW ? +mW[1] : 0;
            losses = mL ? +mL[1] : 0;
        }
        const tierText = tierNode?.textContent?.trim() || "";
        const lpText = lpNode?.textContent?.replace(/[^\d]/g, "") || "";
        const lp = lpText ? +lpText : undefined;
        if (tierText) {
            // division à la fin genre "Gold IV" -> ["Gold", "IV"]
            const parts = tierText.split(/\s+/);
            const tier = parts[0];
            const division = parts[1] || undefined;
            out.ranked = {
                tier,
                division,
                lp,
                wins,
                losses,
            };
        }
        // champs joués (prend les 3 premiers noms visibles)
        const champEls = Array.from(document.querySelectorAll('[data-champion-name], [class*="ChampionName"]'));
        for (const el of champEls.slice(0, 3)) {
            const name = el.innerText?.trim();
            if (!name)
                continue;
            out.champs.push({
                champion: { name },
            });
        }
        return out;
    });
}
// ---------- main ----------
export async function opggConnector(opts) {
    const region = (opts.region || "euw").toLowerCase();
    const query = String(opts.query || "").trim();
    const timeout = opts.timeout ?? 60000;
    const headless = opts.headless ?? true;
    const userAgent = opts.userAgent || pickUA();
    const path = nameTagToPath(query);
    const url = `https://${region}.op.gg/summoners/${region}/${path}?hl=en_US`;
    const errors = [];
    let browser = null;
    let page = null;
    try {
        browser = await chromium.launch({
            headless,
            args: [
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--disable-blink-features=AutomationControlled",
            ],
        });
        const ctx = await browser.newContext({
            userAgent,
            viewport: { width: 1366, height: 768 },
            locale: "en-US",
            timezoneId: "Europe/Paris",
        });
        // bloque images/fonts pour accélérer et limiter l’anti-bot
        await ctx.route("**/*", (route) => {
            const type = route.request().resourceType();
            if (type === "image" || type === "font")
                return route.abort();
            return route.continue();
        });
        page = await ctx.newPage();
        // petite latence random pour mimer un humain
        await page.waitForTimeout(300 + Math.floor(Math.random() * 400));
        const resp = await page.goto(url, { waitUntil: "networkidle", timeout });
        if (!resp || !resp.ok()) {
            errors.push("http_failed");
        }
        // attend __NEXT_DATA__ (meilleur signal)
        await page.waitForSelector("#__NEXT_DATA__", { timeout: Math.min(8000, timeout) }).catch(() => { });
        // essaie 1: __NEXT_DATA__
        let nextData = null;
        try {
            nextData = await page.evaluate(() => {
                const s = document.querySelector("#__NEXT_DATA__");
                if (!s)
                    return null;
                try {
                    return JSON.parse(s.textContent || "");
                }
                catch {
                    return null;
                }
            });
        }
        catch {
            // ignore
        }
        let ranked_solo = null;
        let top_champions = [];
        let raw = undefined;
        if (nextData) {
            raw = nextData;
            const ex = extractFromNextData(nextData);
            ranked_solo = ex.ranked;
            top_champions = ex.champs;
        }
        // fallback DOM si rien
        if (!ranked_solo && (!top_champions || top_champions.length === 0)) {
            const ex2 = await extractFromDOM(page);
            ranked_solo = ex2.ranked;
            top_champions = ex2.champs;
        }
        if (!ranked_solo && (!top_champions || top_champions.length === 0)) {
            errors.push("parse_failed");
        }
        return {
            source: "opgg",
            profile: { region, query, resolvedUrl: url },
            ranked_solo,
            top_champions: top_champions || [],
            attribution: { name: "OP.GG", url: "https://op.gg" },
            errors: errors.length ? errors : ranked_solo || (top_champions && top_champions.length) ? [] : ["parse_failed"],
            fetched_at: new Date().toISOString(),
            raw,
        };
    }
    catch (e) {
        errors.push("antibot_detected");
        return {
            source: "opgg",
            profile: { region, query, resolvedUrl: url },
            ranked_solo: null,
            top_champions: [],
            attribution: { name: "OP.GG", url: "https://op.gg" },
            errors,
            fetched_at: new Date().toISOString(),
        };
    }
    finally {
        try {
            await page?.close();
        }
        catch { }
        try {
            await browser?.close();
        }
        catch { }
    }
}

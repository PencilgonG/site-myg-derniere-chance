import { chromium, } from "playwright";
import { fetch as undiciFetch, ProxyAgent, setGlobalDispatcher } from "undici";
import { logger } from "./log.js";
import fs from "node:fs";
import path from "node:path";
let lastRequestAt = 0;
let circuitOpenUntil = 0;
const jitter = (ms) => Math.floor(ms + Math.random() * ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEBUG = process.env.DEBUG_SCRAPER === "1";
export async function httpGetWithFallback(url, opts) {
    const now = Date.now();
    if (now < circuitOpenUntil) {
        logger.warn({ url }, "circuit_open_serving_undici");
        return undiciOnly(withLocale(url), opts);
    }
    // throttle global
    const minInterval = Math.max(1, Math.floor(1000 / (opts.maxRps ?? 0.5)));
    const since = Date.now() - lastRequestAt;
    if (since < minInterval)
        await sleep(minInterval - since + jitter(50));
    lastRequestAt = Date.now();
    // jusqu'à 5 tentatives Playwright avec backoff si échec parse
    const attempts = 5;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
        try {
            const res = await playwrightStealth(withLocale(url), opts);
            if (!res.antibot && containsNextMarker(res.body))
                return res;
            const wait = (i + 1) * 1200 + jitter(600);
            logger.warn({ url, attempt: i + 1, wait }, "retry_backoff_no_next_data");
            await sleep(wait);
        }
        catch (e) {
            lastErr = e;
            break;
        }
    }
    logger.warn({ url, err: lastErr?.message }, "playwright_failed_fallback_undici");
    const und = await undiciOnly(withLocale(url), opts);
    if (und.antibot)
        circuitOpenUntil = Date.now() + 60_000; // 1 min
    return und;
}
function withLocale(url) {
    try {
        const u = new URL(url);
        if (!u.searchParams.has("hl"))
            u.searchParams.set("hl", "en_US");
        return u.toString();
    }
    catch {
        return url;
    }
}
async function playwrightStealth(url, opts) {
    const t0 = Date.now();
    let browser = null;
    let context = null;
    let page = null;
    // debug helper
    const dump = async (p, name, html, injectedJson) => {
        if (!DEBUG)
            return;
        try {
            const dir = path.join(process.cwd(), ".debug");
            fs.mkdirSync(dir, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            if (html)
                fs.writeFileSync(path.join(dir, `${stamp}-${name}.html`), html, "utf8");
            if (injectedJson)
                fs.writeFileSync(path.join(dir, `${stamp}-${name}.json`), injectedJson, "utf8");
            if (p)
                await p.screenshot({ path: path.join(dir, `${stamp}-${name}.png`), fullPage: true }).catch(() => { });
        }
        catch { }
    };
    try {
        browser = await chromium.launch({
            headless: opts.headless,
            proxy: opts.proxy ? { server: opts.proxy } : undefined,
            args: [
                "--disable-blink-features=AutomationControlled",
                "--disable-dev-shm-usage",
                "--no-sandbox",
                "--disable-gpu",
                "--disable-setuid-sandbox",
                "--disable-features=IsolateOrigins,site-per-process",
                "--disable-web-security",
            ],
        });
        context = await newStealthContext(browser);
        page = await context.newPage();
        // Capture des réponses next/data
        let capturedNextData = null;
        page.on("response", async (res) => {
            try {
                const url = res.url();
                // viser explicitement: /_next/data/{build}/summoners/{region}/{name}.json
                if (/_next\/data\/.*\/summoners\/.*\/.*\.json/i.test(url)) {
                    const ct = res.headers()["content-type"] || "";
                    if (ct.includes("application/json")) {
                        const j = await res.json().catch(() => null);
                        if (j)
                            capturedNextData = j;
                    }
                    else {
                        const t = await res.text().catch(() => "");
                        if (t?.trim().startsWith("{")) {
                            try {
                                capturedNextData = JSON.parse(t);
                            }
                            catch { }
                        }
                    }
                }
            }
            catch { }
        });
        // 1) Visite
        const resp = await page.goto(url, { timeout: opts.timeoutMs, waitUntil: "domcontentloaded" }).catch(() => null);
        // 2) Cookies / consent
        await maybeAcceptCookies(page);
        // 3) Attendre soit script inline, soit la réponse _next/data ciblée
        await waitNextData(page, Math.min(15000, opts.timeoutMs));
        // 4) Gestes “humains”
        await humanize(page);
        // 5) Try encore d’attendre next_data (cas tardif)
        await waitNextData(page, 6000);
        // 6) Collecte DOM + NEXT_DATA (3 voies)
        const content = await page.content();
        const inlineNext = await page
            .evaluate(() => {
            // 1) script inline
            const el = document.querySelector('#__NEXT_DATA__');
            const inline = el?.textContent || null;
            // 2) window.__NEXT_DATA__
            // @ts-ignore
            const w = typeof window !== "undefined" && window.__NEXT_DATA__ ? JSON.stringify(window.__NEXT_DATA__) : null;
            return { inline, windowVar: w };
        })
            .catch(() => ({ inline: null, windowVar: null }));
        const rawJson = inlineNext.inline || inlineNext.windowVar || (capturedNextData ? JSON.stringify(capturedNextData) : null);
        // 7) Build body (+ debug dump si nécessaire)
        let body = content;
        if (rawJson) {
            body = `${content}\n<!--__EXTRACTED_NEXT_DATA__:${encodeURIComponent(rawJson)}-->`;
        }
        else {
            await dump(page, "nodata", content);
        }
        const status = resp?.status() ?? 0;
        const antibot = isAntibot(body) || status === 403 || status === 429;
        // Dump “ok” si debug
        if (DEBUG && rawJson) {
            await dump(page, "withdata", content, rawJson);
        }
        await context.close();
        await browser.close();
        const out = {
            source: "playwright",
            body,
            dom: content,
            latencyMs: Date.now() - t0,
            antibot,
        };
        logger.info({ url, source: out.source, ms: out.latencyMs }, "fetch_done");
        return out;
    }
    catch (e) {
        // en cas d’exception : dump si possible
        if (DEBUG && page) {
            try {
                const html = await page.content().catch(() => "");
                fs.mkdirSync(path.join(process.cwd(), ".debug"), { recursive: true });
                fs.writeFileSync(path.join(process.cwd(), ".debug", `exception.html`), html ?? "", "utf8");
                await page.screenshot({ path: path.join(process.cwd(), ".debug", `exception.png`), fullPage: true }).catch(() => { });
            }
            catch { }
        }
        if (page)
            try {
                await page.close();
            }
            catch { }
        if (context)
            try {
                await context.close();
            }
            catch { }
        if (browser)
            try {
                await browser.close();
            }
            catch { }
        throw e;
    }
}
async function newStealthContext(browser) {
    const ua = process.env.USER_AGENT ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
    const ctx = await browser.newContext({
        userAgent: ua,
        viewport: { width: 1366, height: 900 },
        locale: "en-US",
        timezoneId: "Europe/Paris",
        colorScheme: "dark",
        javaScriptEnabled: true,
        bypassCSP: true,
    });
    // Masquer l'automation
    await ctx.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => false });
        // @ts-ignore
        Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4] });
        // @ts-ignore
        Object.defineProperty(navigator, "languages", {
            get: () => ["en-US", "en", "fr"],
        });
    });
    // En-têtes un peu plus “humains”
    await ctx.route("**/*", async (route) => {
        const headers = {
            ...route.request().headers(),
            "accept-language": "en-US,en;q=0.9,fr;q=0.8",
            "upgrade-insecure-requests": "1",
            "sec-fetch-dest": "document",
            "sec-fetch-mode": "navigate",
            "sec-fetch-site": "none",
        };
        await route.continue({ headers });
    });
    return ctx;
}
async function waitNextData(page, timeoutMs) {
    try {
        const res = await Promise.race([
            page.waitForSelector("#__NEXT_DATA__", { timeout: Math.max(3000, Math.min(7000, timeoutMs)) }),
            page.waitForResponse((r) => /_next\/data\/.*\/summoners\/.*\/.*\.json/i.test(r.url()) && r.status() === 200, { timeout: Math.max(3000, Math.min(9000, timeoutMs)) }),
        ]);
        return !!res;
    }
    catch {
        return false;
    }
}
async function maybeAcceptCookies(page) {
    const selectors = [
        'button:has-text("Accept All")',
        'button:has-text("I agree")',
        "[data-testid='cookie-accept']",
        'button:has-text("Tout accepter")',
        'button:has-text("Accepter")',
        'button[aria-label="accept"]',
    ];
    for (const sel of selectors) {
        try {
            const el = await page.$(sel);
            if (el) {
                await el.click({ delay: 50 + Math.random() * 150 });
                await sleep(200 + jitter(200));
                break;
            }
        }
        catch { }
    }
}
async function humanize(page) {
    const steps = 3 + Math.floor(Math.random() * 2);
    for (let i = 0; i < steps; i++) {
        await page.mouse.move(220 + Math.random() * 500, 220 + Math.random() * 260, {
            steps: 4 + Math.floor(Math.random() * 3),
        });
        await page.evaluate((y) => window.scrollBy({ top: y, left: 0 }), 120 + Math.floor(Math.random() * 220));
        await sleep(150 + jitter(200));
    }
    await page.evaluate(() => window.scrollTo({ top: 0 }));
    await sleep(200 + jitter(200));
}
async function undiciOnly(url, opts) {
    const t0 = Date.now();
    if (opts.proxy) {
        const agent = new ProxyAgent(opts.proxy);
        setGlobalDispatcher(agent);
    }
    const resp = await undiciFetch(url, {
        headers: { "user-agent": process.env.USER_AGENT || "" },
        signal: AbortSignal.timeout(opts.timeoutMs),
    });
    const text = await resp.text();
    const antibot = isAntibot(text) || resp.status === 403 || resp.status === 429;
    return {
        source: "undici",
        body: text,
        latencyMs: Date.now() - t0,
        antibot,
    };
}
function isAntibot(body) {
    return /captcha|cloudflare|attention required|just a moment|access denied|bot detection/i.test(body);
}
function containsNextMarker(html) {
    return /id="__NEXT_DATA__"/.test(html) || /<!--__EXTRACTED_NEXT_DATA__:/.test(html);
}

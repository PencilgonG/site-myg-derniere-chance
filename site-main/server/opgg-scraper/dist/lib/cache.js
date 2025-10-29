import fs from "node:fs/promises";
import path from "node:path";
import { createClient } from "redis";
import { logger } from "./log.js";
export async function buildCache(opts) {
    const ttlSec = Math.max(60, Math.floor((opts.ttlHours ?? Number(process.env.CACHE_TTL_HOURS || 12)) * 3600));
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl) {
        const client = createClient({ url: redisUrl });
        await client.connect();
        return {
            async get(key) {
                const v = await client.get(key);
                logger.info({ key, hit: !!v }, "redis_cache_get");
                return v;
            },
            async set(key, val) {
                await client.set(key, val, { EX: ttlSec });
                logger.info({ key, ttlSec }, "redis_cache_set");
            }
        };
    }
    const dir = path.resolve(".cache");
    await fs.mkdir(dir, { recursive: true });
    return {
        async get(key) {
            const file = path.join(dir, safe(key) + ".json");
            try {
                const stat = await fs.stat(file);
                const age = (Date.now() - stat.mtimeMs) / 1000;
                if (age > ttlSec)
                    return null;
                const buf = await fs.readFile(file, "utf8");
                return buf;
            }
            catch {
                return null;
            }
        },
        async set(key, val) {
            const file = path.join(dir, safe(key) + ".json");
            await fs.writeFile(file, val);
        }
    };
}
const safe = (s) => s.replace(/[^a-z0-9:_-]+/gi, "_");

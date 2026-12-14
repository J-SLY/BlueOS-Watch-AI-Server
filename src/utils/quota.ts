import { and, eq, sql } from 'drizzle-orm'

import { db } from '../db/index.ts'
import { Usage } from '../db/schema.ts'

export interface UsageSnapshot {
    requests: number
    tokens: number
}

export interface TokenUsage {
    promptTokens?: number
    completionTokens?: number
    totalTokens: number
}

/** 每日额度按 UTC 自然日结算 */
export function today(): string {
    return new Date().toISOString().slice(0, 10)
}

export function usageOf(
    userId: number,
    model: string,
    day = today(),
): UsageSnapshot {
    const [row] = db
        .select({ requests: Usage.requests, tokens: Usage.tokens })
        .from(Usage)
        .where(
            and(
                eq(Usage.user, userId),
                eq(Usage.model, model),
                eq(Usage.day, day),
            ),
        )
        .all()
    return row ?? { requests: 0, tokens: 0 }
}

/** 计入一次成功请求的用量（按用户 + 模型 + UTC 日期累计） */
export function recordUsage(
    userId: number,
    model: string,
    tokens: number,
    day = today(),
): void {
    db.insert(Usage)
        .values({
            user: userId,
            model: model,
            day: day,
            requests: 1,
            tokens: tokens,
        })
        .onConflictDoUpdate({
            target: [Usage.user, Usage.model, Usage.day],
            set: {
                requests: sql`${Usage.requests} + 1`,
                tokens: sql`${Usage.tokens} + ${tokens}`,
            },
        })
        .run()
}

const windows = new Map<string, number[]>()

/** 进程内滑动窗口限流：每个用户、每个模型每分钟最多 perMinute 次 */
export function hitRateLimit(
    userId: number,
    model: string,
    perMinute: number,
): boolean {
    const now = Date.now()
    const cutoff = now - 60_000
    const key = `${userId}:${model}`
    let hits = windows.get(key)

    if (!hits) {
        hits = []
        windows.set(key, hits)
    }

    while (hits.length > 0 && hits[0] <= cutoff) hits.shift()

    if (hits.length >= perMinute) return true

    hits.push(now)
    return false
}

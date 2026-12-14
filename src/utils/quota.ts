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

export function usageOf(userId: number, day = today()): UsageSnapshot {
    const [row] = db
        .select({ requests: Usage.requests, tokens: Usage.tokens })
        .from(Usage)
        .where(and(eq(Usage.user, userId), eq(Usage.day, day)))
        .all()
    return row ?? { requests: 0, tokens: 0 }
}

/** 计入一次成功请求的用量（请求数 +1，Token 累加） */
export function recordUsage(
    userId: number,
    tokens: number,
    day = today(),
): void {
    db.insert(Usage)
        .values({
            user: userId,
            day: day,
            requests: 1,
            tokens: tokens,
        })
        .onConflictDoUpdate({
            target: [Usage.user, Usage.day],
            set: {
                requests: sql`${Usage.requests} + 1`,
                tokens: sql`${Usage.tokens} + ${tokens}`,
            },
        })
        .run()
}

const windows = new Map<number, number[]>()

/** 进程内滑动窗口限流：每分钟最多 perMinute 次 */
export function hitRateLimit(userId: number, perMinute: number): boolean {
    const now = Date.now()
    const cutoff = now - 60_000
    let hits = windows.get(userId)

    if (!hits) {
        hits = []
        windows.set(userId, hits)
    }

    while (hits.length > 0 && hits[0] <= cutoff) hits.shift()

    if (hits.length >= perMinute) return true

    hits.push(now)
    return false
}

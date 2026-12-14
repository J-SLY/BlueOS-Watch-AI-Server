import { and, desc, eq } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'

import { getTier, modelCatalog } from '../../config.ts'
import { db } from '../../db/index.ts'
import { Messages, Sessions, Users } from '../../db/schema.ts'
import { Err, Ok } from '../../utils/index.ts'
import { elapsed, logger, preview } from '../../utils/log.ts'
import { hitRateLimit, recordUsage, usageOf } from '../../utils/quota.ts'

const llmRouter = Router()

const chatSchema = z.object({
    user_id: z.coerce.number().int().positive(),
    session_id: z.coerce.number().int().positive(),
    message: z.string().trim().min(1),
})

const SYSTEM_PROMPT =
    '你是一名运行在蓝河手表上的 AI 助手。回答简洁、直接，使用简体中文，' +
    '优先给结论；除非用户要求，控制在 120 字以内，不使用 Markdown 表格。'

llmRouter.post('/chat', async (req, res) => {
    const log = res.locals.log ?? logger
    const body = chatSchema.safeParse(req.body)
    if (!body.success) {
        log.warn('llm.invalid_request', {
            issues: body.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
            })),
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Chat Request'))
        return
    }

    const { user_id, session_id, message } = body.data
    const [user] = await db.select().from(Users).where(eq(Users.id, user_id))
    if (!user) {
        log.warn('llm.user_not_found', { userId: user_id })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    const [session] = await db
        .select()
        .from(Sessions)
        .where(and(eq(Sessions.id, session_id), eq(Sessions.user, user.id)))
    if (!session) {
        log.warn('llm.session_not_found', {
            sessionId: session_id,
            userId: user.id,
        })
        res.status(404).json(Err('NOT_FOUND', 'Session Not Found'))
        return
    }

    const tierModel = getTier(user.level).models.find(
        (entry) => entry.id === session.model,
    )
    if (!tierModel) {
        log.warn('llm.model_forbidden', {
            userId: user.id,
            sessionId: session.id,
            level: user.level,
            model: session.model,
        })
        res.status(403).json(
            Err('FORBIDDEN', `Model not available for level: ${user.level}`),
        )
        return
    }
    const limits = tierModel.limits

    if (message.length > limits.maxInputChars) {
        log.warn('llm.input_too_long', {
            userId: user.id,
            sessionId: session.id,
            chars: message.length,
            limit: limits.maxInputChars,
        })
        res.status(400).json(
            Err(
                'LIMIT_EXCEEDED',
                `Message exceeds ${limits.maxInputChars} characters`,
            ),
        )
        return
    }

    const dailyUsage = usageOf(user.id, session.model)
    if (dailyUsage.requests >= limits.requestsPerDay) {
        log.warn('llm.daily_requests_limited', {
            userId: user.id,
            level: user.level,
            requests: dailyUsage.requests,
            limit: limits.requestsPerDay,
        })
        res.status(429).json(
            Err(
                'LIMIT_EXCEEDED',
                `Daily request limit reached: ${limits.requestsPerDay}`,
            ),
        )
        return
    }

    if (dailyUsage.tokens >= limits.tokensPerDay) {
        log.warn('llm.daily_tokens_limited', {
            userId: user.id,
            level: user.level,
            tokens: dailyUsage.tokens,
            limit: limits.tokensPerDay,
        })
        res.status(429).json(
            Err(
                'LIMIT_EXCEEDED',
                `Daily token limit reached: ${limits.tokensPerDay}`,
            ),
        )
        return
    }

    if (hitRateLimit(user.id, session.model, limits.requestsPerMinute)) {
        log.warn('llm.rate_limited', {
            userId: user.id,
            level: user.level,
            limit: limits.requestsPerMinute,
        })
        res.status(429).json(
            Err(
                'RATE_LIMITED',
                `Rate limit reached: ${limits.requestsPerMinute}/min`,
            ),
        )
        return
    }

    const model = modelCatalog.get(session.model)
    if (!model) {
        log.error('llm.model_missing', { model: session.model })
        res.status(503).json(Err('UNAVAILABLE', 'Model not configured'))
        return
    }

    if (!model.apiKey) {
        log.error('llm.provider_not_configured', {
            provider: model.providerId,
            hint: 'set apiKey for this provider in config.json',
        })
        res.status(503).json(
            Err(
                'UPSTREAM_ERROR',
                `Provider not configured: ${model.providerId}`,
            ),
        )
        return
    }

    const history = await db
        .select({ role: Messages.role, content: Messages.content })
        .from(Messages)
        .where(eq(Messages.session, session.id))
        .orderBy(desc(Messages.id))
        .limit(Math.max(limits.maxMessages - 1, 0))
        .all()
    history.reverse()

    const messages = [...history, { role: 'user' as const, content: message }]
    const chars = messages.reduce(
        (total, item) => total + item.content.length,
        0,
    )
    log.debug('llm.request', {
        userId: user.id,
        sessionId: session.id,
        level: user.level,
        provider: model.providerId,
        model: model.id,
        messages: messages.length,
        chars: chars,
        lastUser: preview(message),
    })

    const startedAt = performance.now()
    let upstream: Response
    try {
        upstream = await fetch(`${model.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${model.apiKey}`,
            },
            body: JSON.stringify({
                model: model.id,
                stream: false,
                max_tokens: limits.maxOutputTokens,
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    ...messages,
                ],
            }),
            signal: AbortSignal.timeout(60_000),
        })
    } catch (error) {
        log.error('llm.unreachable', {
            userId: user.id,
            sessionId: session.id,
            model: model.id,
            durationMs: elapsed(startedAt),
            error: error instanceof Error ? error.message : String(error),
        })
        res.status(502).json(Err('UPSTREAM_ERROR', 'LLM unreachable'))
        return
    }

    const durationMs = elapsed(startedAt)
    const raw = await upstream.text().catch(() => '')
    let result: {
        choices?: { message?: { content?: string } }[]
        error?: { message?: string }
        usage?: {
            prompt_tokens?: number
            completion_tokens?: number
            total_tokens?: number
        }
    } | null = null
    try {
        result = JSON.parse(raw)
    } catch {
        result = null
    }

    const content = result?.choices?.[0]?.message?.content?.trim()
    if (!upstream.ok || !content) {
        log.warn('llm.upstream_error', {
            userId: user.id,
            sessionId: session.id,
            model: model.id,
            status: upstream.status,
            durationMs: durationMs,
            upstreamMessage: result?.error?.message,
            body: preview(raw, 500),
        })
        res.status(502).json(
            Err('UPSTREAM_ERROR', result?.error?.message ?? 'LLM error'),
        )
        return
    }

    const promptTokens = result?.usage?.prompt_tokens
    const completionTokens = result?.usage?.completion_tokens
    const totalTokens =
        result?.usage?.total_tokens ?? Math.ceil((chars + content.length) / 2)

    db.transaction((tx) => {
        tx.insert(Messages)
            .values([
                { session: session.id, role: 'user', content: message },
                {
                    session: session.id,
                    role: 'assistant',
                    content: content,
                    tokens: totalTokens,
                },
            ])
            .run()
        tx.update(Sessions)
            .set({
                updatedAt: new Date(),
                ...(session.title ? {} : { title: preview(message, 24) }),
            })
            .where(eq(Sessions.id, session.id))
            .run()
    })
    recordUsage(user.id, session.model, totalTokens)

    log.info('llm.response', {
        userId: user.id,
        sessionId: session.id,
        model: model.id,
        status: upstream.status,
        durationMs: durationMs,
        contentChars: content.length,
        usage: { promptTokens, completionTokens, totalTokens },
    })
    res.status(200).json(
        Ok({
            role: 'assistant',
            content: content,
            sessionId: session.id,
            model: model.id,
            usage: { promptTokens, completionTokens, totalTokens },
        }),
    )
})

export default llmRouter

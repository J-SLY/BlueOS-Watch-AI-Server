import { and, asc, desc, eq } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'

import { defaultModelId, tierModelIds, type Level } from '../../config.ts'
import { db } from '../../db/index.ts'
import { Messages, Sessions, Users } from '../../db/schema.ts'
import { Err, Ok } from '../../utils/index.ts'
import { logger } from '../../utils/log.ts'

const sessionRouter = Router()

const userIdSchema = z.coerce.number().int().positive()
const titleSchema = z.string().trim().max(60)
const createSchema = z.object({
    user_id: userIdSchema,
    title: titleSchema.optional(),
    model: z.string().trim().min(1).optional(),
})
const updateSchema = z
    .object({
        user_id: userIdSchema,
        title: titleSchema.optional(),
        model: z.string().trim().min(1).optional(),
    })
    .refine((value) => value.title !== undefined || value.model !== undefined, {
        message: 'Nothing to update',
    })

const isAllowed = (level: Level, model: string) =>
    tierModelIds(level).includes(model)

async function findUser(userId: number) {
    const [user] = await db.select().from(Users).where(eq(Users.id, userId))
    return user
}

async function findSession(sessionId: number, userId: number) {
    const [session] = await db
        .select()
        .from(Sessions)
        .where(and(eq(Sessions.id, sessionId), eq(Sessions.user, userId)))
    return session
}

sessionRouter.post('/', async (req, res) => {
    const log = res.locals.log ?? logger
    const body = createSchema.safeParse(req.body)
    if (!body.success) {
        log.warn('session.create_invalid', {
            issues: body.error.issues.map((issue) => issue.message),
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Session'))
        return
    }

    const user = await findUser(body.data.user_id)
    if (!user) {
        log.warn('session.user_not_found', { userId: body.data.user_id })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    const model = body.data.model ?? defaultModelId(user.level)
    if (!isAllowed(user.level, model)) {
        log.warn('session.model_forbidden', {
            userId: user.id,
            level: user.level,
            model: model,
        })
        res.status(403).json(
            Err('FORBIDDEN', `Model not available for level: ${user.level}`),
        )
        return
    }

    const [session] = await db
        .insert(Sessions)
        .values({
            user: user.id,
            title: body.data.title ?? '',
            model: model,
        })
        .returning()
    log.info('session.created', {
        sessionId: session.id,
        userId: user.id,
        model: session.model,
    })
    res.status(201).json(Ok(session))
})

sessionRouter.get('/', async (req, res) => {
    const log = res.locals.log ?? logger
    const parsed = userIdSchema.safeParse(req.query.user_id)
    if (!parsed.success) {
        log.warn('session.list_invalid_user', { user_id: req.query.user_id })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid User-Id'))
        return
    }

    const user = await findUser(parsed.data)
    if (!user) {
        log.warn('session.list_user_not_found', { userId: parsed.data })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    const sessions = await db
        .select()
        .from(Sessions)
        .where(eq(Sessions.user, user.id))
        .orderBy(desc(Sessions.updatedAt), desc(Sessions.id))
    log.debug('session.list', { userId: user.id, count: sessions.length })
    res.status(200).json(Ok(sessions))
})

sessionRouter.get('/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const sessionId = Number(req.params.id)
    const parsed = userIdSchema.safeParse(req.query.user_id)
    if (!Number.isInteger(sessionId) || sessionId <= 0 || !parsed.success) {
        log.warn('session.get_invalid', {
            sessionId: req.params.id,
            user_id: req.query.user_id,
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Session-Id'))
        return
    }

    const session = await findSession(sessionId, parsed.data)
    if (!session) {
        log.warn('session.not_found', {
            sessionId: sessionId,
            userId: parsed.data,
        })
        res.status(404).json(Err('NOT_FOUND', 'Session Not Found'))
        return
    }

    const messages = await db
        .select()
        .from(Messages)
        .where(eq(Messages.session, session.id))
        .orderBy(asc(Messages.id))
    log.debug('session.get', {
        sessionId: session.id,
        messages: messages.length,
    })
    res.status(200).json(Ok({ ...session, messages }))
})

sessionRouter.patch('/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const sessionId = Number(req.params.id)
    const body = updateSchema.safeParse(req.body)
    if (!Number.isInteger(sessionId) || sessionId <= 0 || !body.success) {
        log.warn('session.update_invalid', {
            sessionId: req.params.id,
            issues: body.success
                ? undefined
                : body.error.issues.map((issue) => issue.message),
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Session'))
        return
    }

    const user = await findUser(body.data.user_id)
    if (!user) {
        log.warn('session.update_user_not_found', {
            userId: body.data.user_id,
        })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    if (body.data.model && !isAllowed(user.level, body.data.model)) {
        log.warn('session.update_model_forbidden', {
            userId: user.id,
            level: user.level,
            model: body.data.model,
        })
        res.status(403).json(
            Err('FORBIDDEN', `Model not available for level: ${user.level}`),
        )
        return
    }

    const [updated] = await db
        .update(Sessions)
        .set({
            ...(body.data.title !== undefined
                ? { title: body.data.title }
                : {}),
            ...(body.data.model !== undefined
                ? { model: body.data.model }
                : {}),
            updatedAt: new Date(),
        })
        .where(and(eq(Sessions.id, sessionId), eq(Sessions.user, user.id)))
        .returning()
    if (!updated) {
        log.warn('session.update_not_found', {
            sessionId: sessionId,
            userId: user.id,
        })
        res.status(404).json(Err('NOT_FOUND', 'Session Not Found'))
        return
    }

    log.info('session.updated', {
        sessionId: updated.id,
        userId: user.id,
        title: updated.title,
        model: updated.model,
    })
    res.status(200).json(Ok(updated))
})

sessionRouter.delete('/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const sessionId = Number(req.params.id)
    const parsed = userIdSchema.safeParse(req.query.user_id)
    if (!Number.isInteger(sessionId) || sessionId <= 0 || !parsed.success) {
        log.warn('session.delete_invalid', {
            sessionId: req.params.id,
            user_id: req.query.user_id,
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Session-Id'))
        return
    }

    const [deleted] = await db
        .delete(Sessions)
        .where(and(eq(Sessions.id, sessionId), eq(Sessions.user, parsed.data)))
        .returning({ id: Sessions.id })
    if (!deleted) {
        log.warn('session.delete_not_found', {
            sessionId: sessionId,
            userId: parsed.data,
        })
        res.status(404).json(Err('NOT_FOUND', 'Session Not Found'))
        return
    }

    log.info('session.deleted', { sessionId: deleted.id, userId: parsed.data })
    res.status(200).json(Ok(deleted))
})

export default sessionRouter

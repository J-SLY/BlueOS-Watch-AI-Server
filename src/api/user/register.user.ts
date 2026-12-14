import { Router } from 'express'
import { z } from 'zod'
import { Err, Ok } from '../../utils/index.ts'
import { logger } from '../../utils/log.ts'
import { db } from '../../db/index.ts'
import { Users } from '../../db/schema.ts'
const schema = z.object({
    sn: z
        .string()
        .trim()
        .min(4)
        .max(64)
        .regex(/^[A-Za-z0-9._:-]+$/),
})
const userRegisterRouter = Router()
userRegisterRouter.post('/', async (req, res) => {
    const log = res.locals.log ?? logger
    const body = schema.safeParse(req.body)
    if (!body.success) {
        log.warn('user.register_invalid', {
            issues: body.error.issues.map((issue) => issue.message),
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid serial-number'))
        return
    }

    const [user] = await db
        .insert(Users)
        .values({
            sn: body.data.sn,
        })
        .onConflictDoNothing({ target: Users.sn })
        .returning()
    if (user) {
        log.info('user.registered', { userId: user.id, sn: user.sn })
        res.status(201).json(Ok(user))
    } else {
        log.info('user.register_conflict', { sn: body.data.sn })
        res.status(409).json(
            Err('ALREADY_EXISTS', 'This serial-number has already exists'),
        )
    }
})
export default userRegisterRouter

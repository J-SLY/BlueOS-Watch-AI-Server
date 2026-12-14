import { eq } from 'drizzle-orm'
import { Router, type Response } from 'express'

import { getTier, tierModels } from '../../config.ts'
import { db } from '../../db/index.ts'
import { Users } from '../../db/schema.ts'
import { Err, Ok } from '../../utils/index.ts'
import { logger } from '../../utils/log.ts'

const userTierRouter = Router()

userTierRouter.get('/', (req, res) => {
    res.status(404).json({
        endpoints: ['/api/user/tier/id/:id', '/api/user/tier/sn/:sn'],
    })
})

const respond = (res: Response, user: typeof Users.$inferSelect) => {
    const tier = getTier(user.level)
    res.status(200).json(
        Ok({
            level: user.level,
            models: tierModels(user.level),
            limits: tier.limits,
        }),
    )
}

userTierRouter.get('/id/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
        log.warn('user.tier_invalid_id', { id: req.params.id })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid ID'))
        return
    }

    const [user] = await db.select().from(Users).where(eq(Users.id, id))
    if (!user) {
        log.warn('user.tier_not_found', { userId: id })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    log.debug('user.tier', { userId: user.id, level: user.level })
    respond(res, user)
})

userTierRouter.get('/sn/:sn', async (req, res) => {
    const log = res.locals.log ?? logger
    const sn = req.params.sn

    const [user] = await db.select().from(Users).where(eq(Users.sn, sn))
    if (!user) {
        log.warn('user.tier_sn_not_found', { sn: sn })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    log.debug('user.tier_sn', { userId: user.id, level: user.level })
    respond(res, user)
})

export default userTierRouter

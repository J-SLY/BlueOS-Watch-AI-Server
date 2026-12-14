import { Router } from 'express'
import { db } from '../../db/index.ts'
import { Users } from '../../db/schema.ts'
import { eq } from 'drizzle-orm'
import { Err, Ok } from '../../utils/index.ts'
import { logger } from '../../utils/log.ts'

const userQueryRouter = Router()

userQueryRouter.get('/', (req, res) => {
    res.status(404).json({
        endpoints: ['/api/user/query/id/:id', '/api/user/query/sn/:sn'],
    })
})
userQueryRouter.get('/id/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
        log.warn('user.query_invalid_id', { id: req.params.id })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid ID'))
        return
    }

    const [user] = await db.select().from(Users).where(eq(Users.id, id))
    if (!user) {
        log.warn('user.query_not_found', { userId: id })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    log.debug('user.query', { userId: user.id, sn: user.sn })
    res.status(200).json(Ok(user))
})
userQueryRouter.get('/sn/:sn', async (req, res) => {
    const log = res.locals.log ?? logger
    const sn = req.params.sn

    const [user] = await db.select().from(Users).where(eq(Users.sn, sn))
    if (!user) {
        log.warn('user.query_sn_not_found', { sn: sn })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    log.debug('user.query_sn', { userId: user.id, sn: user.sn })
    res.status(200).json(Ok(user))
})
export default userQueryRouter

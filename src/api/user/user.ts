import { Router } from 'express'
import userPayRouter from './pay.user.ts'
import userQueryRouter from './query.user.ts'
import userRegisterRouter from './register.user.ts'
import userTierRouter from './tier.user.ts'

const userRouter = Router()

userRouter.get('/', (req, res) => {
    res.status(404).json({
        endpoints: [
            '/api/user/query',
            '/api/user/register',
            '/api/user/pay',
            '/api/user/tier',
        ],
    })
})
userRouter.use('/query', userQueryRouter)
userRouter.use('/register', userRegisterRouter)
userRouter.use('/pay', userPayRouter)
userRouter.use('/tier', userTierRouter)
export default userRouter

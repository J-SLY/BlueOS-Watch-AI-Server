import { Router } from 'express'

import llmRouter from './llm/llm.ts'
import sessionRouter from './session/session.ts'
import userRouter from './user/user.ts'

const root = Router()

root.use('/user', userRouter)
root.use('/llm', llmRouter)
root.use('/session', sessionRouter)

export default root

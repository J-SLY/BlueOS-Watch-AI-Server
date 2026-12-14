import crypto from 'node:crypto'
import express, {
    type NextFunction,
    type Request,
    type Response,
} from 'express'

import root from './api/index.ts'
import { config } from './config.ts'
import { db } from './db/index.ts'
import { Users } from './db/schema.ts'
import { Err, Ok } from './utils/index.ts'
import { elapsed, logger } from './utils/log.ts'

const app = express()

app.set('trust proxy', true)
app.use((req, res, next) => {
    const requestId = crypto.randomUUID()
    const log = logger.child({ requestId: requestId })
    res.locals.requestId = requestId
    res.locals.log = log
    res.setHeader('X-Request-Id', requestId)

    const startedAt = performance.now()
    log.debug('request.start', {
        method: req.method,
        path: req.originalUrl,
        ip: req.ip,
        contentLength: req.headers['content-length'],
    })

    res.on('finish', () => {
        const meta = {
            method: req.method,
            path: req.originalUrl,
            status: res.statusCode,
            durationMs: elapsed(startedAt),
            ip: req.ip,
        }
        const quiet = req.path === '/health'
        if (res.statusCode >= 500) log.error('request.finish', meta)
        else if (res.statusCode >= 400) log.warn('request.finish', meta)
        else if (quiet) log.debug('request.finish', meta)
        else log.info('request.finish', meta)
    })
    next()
})
app.use(express.json())

app.use('/api', root)

app.get('/health', (req, res) => {
    const log = res.locals.log ?? logger
    const startedAt = performance.now()
    try {
        db.select({ id: Users.id }).from(Users).limit(1).all()
    } catch (error) {
        log.error('health.db_error', {
            durationMs: elapsed(startedAt),
            error: error instanceof Error ? error.message : String(error),
        })
        res.status(503).json(Err('UNAVAILABLE', 'Database unavailable'))
        return
    }

    log.debug('health.ok', { dbMs: elapsed(startedAt) })
    res.status(200).json(
        Ok({
            status: 'ok',
            uptime: Math.round(process.uptime()),
            timestamp: new Date().toISOString(),
            db: 'ok',
            llmConfigured: config.providers.every(
                (provider) => provider.apiKey !== '',
            ),
        }),
    )
})
app.get('/', (req, res) => {
    res.status(404).json({
        endpoints: ['/api/user', '/api/llm', '/api/session', '/health'],
    })
})
app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    const log = res.locals.log ?? logger
    const message =
        error instanceof Error ? error.message : String(error ?? 'Unknown')
    log.error('request.error', {
        method: req.method,
        path: req.originalUrl,
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
    })
    res.status(500).json({
        message: message,
    })
})
export default app

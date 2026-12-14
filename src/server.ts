import app from './app.ts'
import { config, modelCatalog, tierModelIds, Levels } from './config.ts'
import { logger } from './utils/log.ts'

const rawPort = process.env.PORT?.trim() || '3000'
const PORT = Number(rawPort)
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
    throw new Error(`Invalid PORT: ${rawPort}`)
}

logger.info('server.start', {
    port: PORT,
    node: process.version,
    cwd: process.cwd(),
    logLevel: process.env.LOG_LEVEL || 'info',
    llm: {
        providers: config.providers.map((provider) => ({
            id: provider.id,
            baseUrl: provider.baseUrl,
            models: provider.models.map((model) => model.id),
            configured: Boolean(provider.apiKey),
        })),
        models: modelCatalog.size,
        tiers: Object.fromEntries(
            Levels.map((level) => [level, tierModelIds(level)]),
        ),
    },
    pay: {
        id: config.pay.id,
        gateway: config.pay.url,
        notifyUrl: `${config.url}/api/user/pay/fallback`,
    },
})

process.on('unhandledRejection', (reason) => {
    logger.error('process.unhandledRejection', {
        error: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : undefined,
    })
})

process.on('uncaughtException', (error) => {
    logger.error('process.uncaughtException', {
        error: error.message,
        stack: error.stack,
    })
})

app.listen(PORT, () => {
    logger.info('server.listening', {
        url: `http://localhost:${PORT}`,
    })
})

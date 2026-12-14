type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVELS: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
}

export type LogMeta = Record<string, unknown>

function threshold(): number {
    const raw = (process.env.LOG_LEVEL || 'info').toLowerCase()
    return LEVELS[raw as LogLevel] ?? LEVELS.info
}

function serialize(value: unknown): string {
    return JSON.stringify(value, (_, item) =>
        typeof item === 'bigint' ? Number(item) : item,
    )
}

function write(
    level: LogLevel,
    message: string,
    base: LogMeta,
    meta?: LogMeta,
): void {
    if (LEVELS[level] < threshold()) return

    // 过滤业务字段中的保留键，避免 meta 覆盖 message/level/time
    const extra = Object.fromEntries(
        Object.entries(meta ?? {}).filter(
            ([key]) => key !== 'time' && key !== 'level' && key !== 'message',
        ),
    )
    const entry = {
        time: new Date().toISOString(),
        level: level,
        message: message,
        ...base,
        ...extra,
    }
    const line = serialize(entry)

    if (level === 'error') console.error(line)
    else if (level === 'warn') console.warn(line)
    else console.log(line)
}

export interface Logger {
    debug(message: string, meta?: LogMeta): void
    info(message: string, meta?: LogMeta): void
    warn(message: string, meta?: LogMeta): void
    error(message: string, meta?: LogMeta): void
    child(meta: LogMeta): Logger
}

function create(base: LogMeta): Logger {
    return {
        debug: (message, meta) => write('debug', message, base, meta),
        info: (message, meta) => write('info', message, base, meta),
        warn: (message, meta) => write('warn', message, base, meta),
        error: (message, meta) => write('error', message, base, meta),
        child: (meta) => create({ ...base, ...meta }),
    }
}

export const logger = create({})

/** 单调时钟，用于计算耗时（毫秒） */
export function elapsed(startedAt: number): number {
    return Math.round(performance.now() - startedAt)
}

/** 截断长文本，避免日志被大 payload 淹没 */
export function preview(value: string, max = 120): string {
    return value.length > max ? value.slice(0, max) + '…' : value
}

import { eq } from 'drizzle-orm'
import { Router } from 'express'
import { toBuffer } from 'qrcode'

import { config } from '../../config.ts'
import { Err, Ok, signParams, verifyParams } from '../../utils/index.ts'
import { elapsed, logger, preview } from '../../utils/log.ts'
import { Orders, Roles, Users } from '../../db/schema.ts'
import { db } from '../../db/index.ts'

type Product = (typeof Roles)[number]

const Levels = ['user', ...Roles] as const

const isProduct = (value: unknown): value is Product =>
    typeof value === 'string' && (Roles as readonly string[]).includes(value)

const userPayRouter = Router()

userPayRouter.get('/qrcode/', async (req, res) => {
    const log = res.locals.log ?? logger
    const { user_id, method, product } = req.query
    const user = Number(user_id)
    if (!Number.isInteger(user) || user <= 0) {
        log.warn('pay.invalid_user', { user_id: user_id })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid User-Id'))
        return
    }

    if (method !== 'alipay' && method !== 'wxpay') {
        log.warn('pay.invalid_method', { method: method })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Pay-Method'))
        return
    }

    if (!isProduct(product)) {
        log.warn('pay.invalid_product', { product: product })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Product'))
        return
    }

    const [owner] = await db
        .select({ id: Users.id })
        .from(Users)
        .where(eq(Users.id, user))
    if (!owner) {
        log.warn('pay.user_not_found', { userId: user })
        res.status(404).json(Err('NOT_FOUND', 'User Not Found'))
        return
    }

    const [order] = await db
        .insert(Orders)
        .values({
            user: user,
            amount: 0,
            product: product,
        })
        .returning()
    log.info('pay.order_created', {
        orderId: order.id,
        userId: user,
        product: product,
        method: method,
        amount: config.product[product],
    })
    const body = {
        pid: config.pay.id,
        method: 'web',
        device: 'pc',
        type: method,
        out_trade_no: order.id,
        notify_url: `${config.url}/api/user/pay/fallback`,
        name: product,
        money: config.product[product].toFixed(2),
        clientip: req.ip ?? '',
        timestamp: Math.floor(Date.now() / 1000),
        sign_type: 'RSA',
    }
    const sign = signParams(body, config.pay.key.private)
    log.debug('pay.create_request', {
        orderId: order.id,
        url: `${config.pay.url}/api/pay/create`,
        notifyUrl: body.notify_url,
        money: body.money,
        timestamp: body.timestamp,
    })

    const startedAt = performance.now()
    let response: Response
    try {
        response = await fetch(`${config.pay.url}/api/pay/create`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams(
                Object.entries({ ...body, sign }).map(([key, value]) => [
                    key,
                    String(value),
                ]),
            ).toString(),
        })
    } catch (error) {
        log.error('pay.create_unreachable', {
            orderId: order.id,
            durationMs: elapsed(startedAt),
            error: error instanceof Error ? error.message : String(error),
        })
        res.status(502).json(Err('UPSTREAM_ERROR', 'Pay gateway unreachable'))
        return
    }

    const durationMs = elapsed(startedAt)
    const raw = await response.text().catch(() => '')
    let result: {
        code?: number
        msg?: string
        pay_info?: string
        pay_type?: string
        trade_no?: string
    } | null = null
    try {
        result = JSON.parse(raw)
    } catch {
        result = null
    }

    if (!response.ok || !result || result.code !== 0 || !result.pay_info) {
        log.warn('pay.create_error', {
            orderId: order.id,
            status: response.status,
            durationMs: durationMs,
            upstreamMessage: result?.msg,
            body: preview(raw, 500),
        })
        res.status(502).json(
            Err('UPSTREAM_ERROR', result?.msg ?? 'Pay gateway error'),
        )
        return
    }

    const qrcode = await toBuffer(result.pay_info, {
        type: 'png',
        width: 300,
        margin: 1,
    })
    log.info('pay.qrcode_ready', {
        orderId: order.id,
        tradeNo: result.trade_no,
        payType: result.pay_type,
        durationMs: durationMs,
        bytes: qrcode.length,
    })
    res.status(200)
        .type('image/png')
        .set('Cache-Control', 'no-store')
        .set('X-Order-Id', String(order.id))
        .send(qrcode)
})
userPayRouter.get('/fallback', async (req, res) => {
    const log = res.locals.log ?? logger
    const body: Record<string, string> = {}
    for (const [key, value] of Object.entries(req.query)) {
        if (typeof value === 'string') body[key] = value
    }

    log.debug('pay.fallback_received', {
        pid: body.pid,
        outTradeNo: body.out_trade_no,
        tradeNo: body.trade_no,
        tradeStatus: body.trade_status,
        money: body.money,
        type: body.type,
        ip: req.ip,
    })

    if (!verifyParams(body, config.pay.key.public)) {
        log.warn('pay.fallback_invalid_sign', {
            pid: body.pid,
            outTradeNo: body.out_trade_no,
            tradeStatus: body.trade_status,
            ip: req.ip,
        })
        res.status(400).type('text/plain').send('fail')
        return
    }

    if (body.pid !== String(config.pay.id)) {
        log.warn('pay.fallback_pid_mismatch', {
            expected: config.pay.id,
            actual: body.pid,
        })
        res.status(400).type('text/plain').send('fail')
        return
    }

    if (body.trade_status !== 'TRADE_SUCCESS') {
        log.info('pay.fallback_ignored', {
            outTradeNo: body.out_trade_no,
            tradeStatus: body.trade_status,
        })
        res.status(200).type('text/plain').send('success')
        return
    }

    const orderId = Number(body.out_trade_no)
    if (!Number.isInteger(orderId) || orderId <= 0) {
        log.warn('pay.fallback_invalid_order', {
            outTradeNo: body.out_trade_no,
        })
        res.status(400).type('text/plain').send('fail')
        return
    }

    const [order] = await db.select().from(Orders).where(eq(Orders.id, orderId))
    if (!order) {
        log.warn('pay.fallback_order_not_found', { orderId: orderId })
        res.status(400).type('text/plain').send('fail')
        return
    }

    const paid = Number(body.money)
    if (!Number.isFinite(paid) || paid !== config.product[order.product]) {
        log.warn('pay.fallback_amount_mismatch', {
            orderId: orderId,
            paid: body.money,
            expected: config.product[order.product],
        })
        res.status(400).type('text/plain').send('fail')
        return
    }

    if (order.status === 'unpaid') {
        let previousLevel: string | undefined = undefined
        db.transaction((tx) => {
            tx.update(Orders)
                .set({ amount: paid, status: 'paid' })
                .where(eq(Orders.id, order.id))
                .run()

            const [user] = tx
                .select()
                .from(Users)
                .where(eq(Users.id, order.user))
                .all()
            if (
                user &&
                Levels.indexOf(order.product) > Levels.indexOf(user.level)
            ) {
                previousLevel = user.level
                tx.update(Users)
                    .set({ level: order.product })
                    .where(eq(Users.id, user.id))
                    .run()
            }
        })
        log.info('pay.fallback_paid', {
            orderId: order.id,
            userId: order.user,
            product: order.product,
            amount: paid,
            previousLevel: previousLevel,
            newLevel: order.product,
        })
    } else {
        log.info('pay.fallback_duplicate', {
            orderId: order.id,
            status: order.status,
        })
    }

    res.status(200).type('text/plain').send('success')
})
userPayRouter.get('/status/:id', async (req, res) => {
    const log = res.locals.log ?? logger
    const orderId = Number(req.params.id)
    const userId = Number(req.query.user_id)
    if (
        !Number.isInteger(orderId) ||
        orderId <= 0 ||
        !Number.isInteger(userId) ||
        userId <= 0
    ) {
        log.warn('pay.status_invalid', {
            orderId: req.params.id,
            userId: req.query.user_id,
        })
        res.status(400).json(Err('INVALID_PARAMS', 'Invalid Order-Id'))
        return
    }

    const [order] = await db.select().from(Orders).where(eq(Orders.id, orderId))
    if (!order || order.user !== userId) {
        log.warn('pay.status_order_not_found', {
            orderId: orderId,
            userId: userId,
        })
        res.status(404).json(Err('NOT_FOUND', 'Order Not Found'))
        return
    }

    log.debug('pay.status', {
        orderId: order.id,
        userId: userId,
        status: order.status,
        product: order.product,
    })
    res.status(200).json(
        Ok({
            id: order.id,
            status: order.status,
            product: order.product,
            amount: order.amount,
        }),
    )
})
export default userPayRouter

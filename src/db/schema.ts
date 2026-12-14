import { sql } from 'drizzle-orm'
import {
    index,
    integer,
    primaryKey,
    real,
    sqliteTable,
    text,
} from 'drizzle-orm/sqlite-core'

export const Users = sqliteTable('users', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sn: text('serial_number').notNull().unique('serial_number_unique'),
    level: text('level', { enum: ['user', 'vip', 'vvip', 'vvvip'] })
        .notNull()
        .default('user'),
})

export const Roles = ['vip', 'vvip', 'vvvip'] as const

export const Sessions = sqliteTable(
    'sessions',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        user: integer('user')
            .notNull()
            .references(() => Users.id, { onDelete: 'cascade' }),
        title: text('title').notNull().default(''),
        model: text('model').notNull(),
        createdAt: integer('created_at', { mode: 'timestamp' })
            .notNull()
            .default(sql`(unixepoch())`),
        updatedAt: integer('updated_at', { mode: 'timestamp' })
            .notNull()
            .default(sql`(unixepoch())`),
    },
    (t) => [index('sessions_user_id_idx').on(t.user)],
)

export const Messages = sqliteTable(
    'messages',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        session: integer('session')
            .notNull()
            .references(() => Sessions.id, { onDelete: 'cascade' }),
        role: text('role', { enum: ['user', 'assistant'] }).notNull(),
        content: text('content').notNull(),
        tokens: integer('tokens').notNull().default(0),
        createdAt: integer('created_at', { mode: 'timestamp' })
            .notNull()
            .default(sql`(unixepoch())`),
    },
    (t) => [index('messages_session_id_idx').on(t.session)],
)

export const Usage = sqliteTable(
    'usage',
    {
        user: integer('user')
            .notNull()
            .references(() => Users.id, { onDelete: 'cascade' }),
        model: text('model').notNull(),
        /** UTC 日期，格式 YYYY-MM-DD */
        day: text('day').notNull(),
        requests: integer('requests').notNull().default(0),
        tokens: integer('tokens').notNull().default(0),
    },
    (t) => [primaryKey({ columns: [t.user, t.model, t.day] })],
)

export const Orders = sqliteTable(
    'orders',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        user: integer('user')
            .notNull()
            .references(() => Users.id, { onDelete: 'cascade' }),
        amount: real('amount').notNull(),
        product: text('product', { enum: Roles }).notNull(),
        time: integer('time', { mode: 'timestamp' })
            .notNull()
            .default(sql`(unixepoch())`),
        status: text('status', { enum: ['unpaid', 'paid', 'finished'] })
            .notNull()
            .default('unpaid'),
    },
    (t) => [index('orders_user_id_idx').on(t.user)],
)

import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'

import * as schema from './schema.ts'
import { logger } from '../utils/log.ts'

const dbPath = path.resolve(process.cwd(), 'data/db.sqlite')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })

const sqlite = new Database(dbPath)
sqlite.pragma('journal_mode = WAL')
logger.info('db.open', { path: dbPath })

export const db = drizzle(sqlite, { schema })

import 'dotenv/config'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql as rawSql } from 'drizzle-orm'
import * as schema from './schema/index.js'
import { withPreparedStatements } from './preparedClient.js'
import { createLogger } from '../utils/logger.js'

const log = createLogger('db')

const url = process.env.DATABASE_URL
if (!url) {
    throw new Error('DATABASE_URL is not set')
}

// Direct Postgres connection via the Supabase session pooler (prepared statements need session mode).
const sql = postgres(url, { max: 5 })

export const pg = drizzle(withPreparedStatements(sql), { schema })

/** Runs `select 1`; logs the result and never throws. */
export async function checkDbConnection(): Promise<boolean> {
    try {
        await pg.execute(rawSql`select 1`)
        log.info('db_connected')
        return true
    } catch (err) {
        log.error('db_connection_failed', {
            error: err instanceof Error ? err.message : String(err),
        })
        return false
    }
}

export async function closeDb(): Promise<void> {
    await sql.end({ timeout: 5 })
}

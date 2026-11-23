import 'dotenv/config'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema/index.js'

const url = process.env.DATABASE_URL
if (!url) {
    throw new Error('DATABASE_URL is not set')
}

// Direct Postgres connection via the Supabase session pooler.
const sql = postgres(url, { max: 5 })

export const pg = drizzle(sql, { schema })

export async function closeDb(): Promise<void> {
    await sql.end({ timeout: 5 })
}

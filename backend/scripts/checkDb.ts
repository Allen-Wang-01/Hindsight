/**
 * Checks the direct Postgres connection.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/checkDb.ts
 *
 * Requires in .env: DATABASE_URL
 */
import { sql } from 'drizzle-orm'
import { pg, closeDb } from '../db/client.js'

try {
    const rows = await pg.execute(sql`select 1 as ok`)
    console.log('Postgres connection OK:', rows[0])
} catch (err) {
    console.error('Postgres connection failed:', err)
    process.exitCode = 1
} finally {
    await closeDb()
}

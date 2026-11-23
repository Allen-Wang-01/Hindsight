/**
 * Checks the direct Postgres connection.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/checkDb.ts
 *
 * Requires in .env: DATABASE_URL
 */
import { checkDbConnection, closeDb } from '../db/client.js'

const ok = await checkDbConnection()
await closeDb()
process.exitCode = ok ? 0 : 1

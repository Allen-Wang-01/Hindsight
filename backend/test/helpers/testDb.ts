import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import * as schema from '../../db/schema/index.js'
import { users, type User } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'

const migrationsFolder = fileURLToPath(new URL('../../db/migrations', import.meta.url))
const llmTracesSqlPath = fileURLToPath(new URL('../../SQL/llm_traces.sql', import.meta.url))

export interface TestDb {
    db: Db
    truncateAll: () => Promise<void>
    /** Creates the legacy llm_traces table from SQL/llm_traces.sql. */
    createLlmTraces: () => Promise<void>
    close: () => Promise<void>
}

/** Creates an in-memory Postgres (PGlite) with all migrations applied. */
export async function createTestDb(): Promise<TestDb> {
    const client = new PGlite({ extensions: { vector } })
    const db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder })

    const truncateAll = async () => {
        const rows = await db.execute<{ tablename: string }>(
            sql`select tablename from pg_tables where schemaname = 'public'`,
        )
        const names = rows.rows.map((r) => `"${r.tablename}"`)
        if (names.length > 0) {
            await db.execute(sql.raw(`truncate ${names.join(', ')} cascade`))
        }
    }

    const createLlmTraces = async () => {
        await client.exec(await readFile(llmTracesSqlPath, 'utf8'))
    }

    return { db, truncateAll, createLlmTraces, close: () => client.close() }
}

export async function insertTestUser(db: Db, overrides: Partial<typeof users.$inferInsert> = {}): Promise<User> {
    const id = overrides.id ?? randomUUID()
    const [row] = await db
        .insert(users)
        .values({
            id,
            username: `user-${id}`,
            email: `${id}@test.local`,
            passwordHash: 'hash',
            ...overrides,
        })
        .returning()
    if (!row) throw new Error('insertTestUser returned no row')
    return row
}

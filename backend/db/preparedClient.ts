// Wraps a postgres.js client so Drizzle's parameterized queries run as prepared statements.
// Unprepared queries with string parameters cost an extra round trip to describe parameter types.

type Fn = (...args: unknown[]) => unknown

export function withPreparedStatements<T extends object>(client: T): T {
    return new Proxy(client, {
        get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver)
            if (typeof value !== 'function') return value
            const fn = value as Fn

            if (prop === 'unsafe') {
                return (...args: unknown[]) => {
                    const [query, params, options] = args
                    if (Array.isArray(params) && params.length > 0) {
                        return fn.call(target, query, params, { ...(options as object | undefined), prepare: true })
                    }
                    return fn.apply(target, args)
                }
            }
            // Transactions and savepoints hand their callback a scoped client: wrap that too.
            if (prop === 'begin' || prop === 'savepoint') {
                return (...args: unknown[]) =>
                    fn.apply(
                        target,
                        args.map((arg) =>
                            typeof arg === 'function'
                                ? (scoped: object) => (arg as Fn)(withPreparedStatements(scoped))
                                : arg,
                        ),
                    )
            }
            return fn.bind(target)
        },
    })
}

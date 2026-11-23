// Business clock: all business time (due dates, idle days, feed timing) comes from now().
// Latency/timeout measurement keeps using real time.

type ClockFn = () => Date

const realClock: ClockFn = () => new Date()

let current: ClockFn = realClock

export function now(): Date {
    return current()
}

export function setClockForTests(fn: ClockFn): void {
    current = fn
}

export function resetClock(): void {
    current = realClock
}

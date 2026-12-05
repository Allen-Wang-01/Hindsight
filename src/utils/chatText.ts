// Small text helpers for the chat UI.

const STOP_NOTES: Record<string, string> = {
    aborted: 'Stopped.',
    error: 'Something went wrong while replying. Try sending again.',
    incomplete: 'The reply was cut short.',
    max_turns: 'Stopped at this reply’s step limit.',
    max_tool_calls: 'Stopped at this reply’s action limit.',
    max_cost: 'Stopped at this reply’s cost limit.',
    max_input_tokens: 'The conversation is too long to continue here.',
}

/** A note under a reply for anything but a normal finish. */
export function stopNote(stopReason: string | null): string | null {
    if (!stopReason || stopReason === 'model_done') return null
    return STOP_NOTES[stopReason] ?? `Ended: ${stopReason}`
}

export const MAX_FAULTS = 3

/** Splits comma- or newline-separated fault specs. */
export function parseFaultSpecs(text: string): string[] {
    return text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)
}

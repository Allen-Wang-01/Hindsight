import axios from "axios";

// Reads the server's message from an axios error, or returns the fallback.
export function getApiErrorMessage(
    error: unknown,
    fallback: string,
    field: "message" | "error" = "message",
): string {
    if (axios.isAxiosError(error)) {
        const value: unknown = error.response?.data?.[field];
        if (typeof value === "string" && value) return value;
    }
    return fallback;
}

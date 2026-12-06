// Embeds texts in batches. lib/embeddings.js builds its client on import, so it is loaded on first use.

export interface EmbedMeta {
    callSite: string
    userId: string
    recordId?: string
}

export type EmbedTexts = (texts: string[], meta: EmbedMeta) => Promise<number[][]>

const BATCH_SIZE = 100

export const embedTexts: EmbedTexts = async (texts, meta) => {
    if (texts.length === 0) return []
    const { generateEmbeddingsBatch } = await import('./embeddings.js')
    const out: number[][] = []
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        out.push(...((await generateEmbeddingsBatch(texts.slice(i, i + BATCH_SIZE), meta)) as number[][]))
    }
    return out
}

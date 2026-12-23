// Which Ollama models SpaceScope suggests, and which one it uses when the user has not chosen.
// Used by both the window (to draw the model menu) and the main process (to pick a model).

export interface ModelInfo {
    name: string
    /** Bytes on disk */
    size: number
    /** Accepts images */
    vision: boolean
    /** Can call tools, which is what lets the expert look things up and work the app */
    tools: boolean
    /** Reasons before it answers */
    thinking: boolean
}

export type ModelPurpose = 'chat' | 'vision'

export interface Recommendation {
    /** The name to pull from the Ollama library */
    name: string
    /** Download size in GB, as listed on ollama.com in December 2026 */
    sizeGb: number
    vision: boolean
    tools: boolean
    thinking: boolean
    /** Roughly how much memory the model wants: light ≈ 8 GB, balanced ≈ 16 GB, strong ≈ 24 GB */
    tier: 'light' | 'balanced' | 'strong'
}

/**
 * Models worth offering, best first within each tier. All of them can call tools, which the
 * expert needs; the ones with vision can also look at attached pictures.
 */
export const RECOMMENDED: Recommendation[] = [
    { name: 'qwen3.8:27b', sizeGb: 18, vision: true, tools: true, thinking: true, tier: 'strong' },
    { name: 'gemma4:26b', sizeGb: 18, vision: true, tools: true, thinking: true, tier: 'strong' },
    { name: 'gpt-oss:20b', sizeGb: 14, vision: false, tools: true, thinking: true, tier: 'balanced' },
    { name: 'gemma4:12b', sizeGb: 8, vision: true, tools: true, thinking: true, tier: 'balanced' },
    { name: 'qwen3.5:9b', sizeGb: 6.6, vision: true, tools: true, thinking: true, tier: 'balanced' },
    { name: 'gemma4:e4b', sizeGb: 6.6, vision: true, tools: true, thinking: true, tier: 'light' },
    { name: 'qwen3.5:4b', sizeGb: 3.3, vision: true, tools: true, thinking: true, tier: 'light' },
]

/**
 * Preference order when the choice is left to the app. A model family earlier in the list wins.
 * For conversations the bigger, tool-calling models come first; for describing images during an
 * analysis a small, quick vision model is the better pick.
 */
const PREFERENCE: Record<ModelPurpose, RegExp[]> = {
    chat: [
        /^qwen3\.8/, /^gpt-oss/, /^gemma4:(26|31)b/, /^qwen4/, /^qwen3\.6/, /^qwen3\.5:(27|35|122)b/,
        /^gemma4:12b/, /^qwen3\.5:9b/, /^gemma4/, /^qwen3\.5/, /^qwen3/, /^mistral-small/, /^llama3\.[123]/,
    ],
    vision: [
        /^qwen3-vl:8b/, /^qwen3\.5:9b/, /^gemma4:e4b/, /^gemma4:12b/, /^qwen3-vl/, /^qwen3\.5:4b/,
        /^qwen3\.5/, /^gemma4/, /^qwen3\.[68]/, /^gemma3/,
    ],
}

/** Models from outside the Ollama library (hf.co/…, user/…): their prompt templates vary in quality */
const isThirdParty = (name: string) => name.includes('/')

function rank(model: ModelInfo, purpose: ModelPurpose): number {
    const name = model.name.toLowerCase()
    const position = PREFERENCE[purpose].findIndex(pattern => pattern.test(name))
    let score = position >= 0 ? position : PREFERENCE[purpose].length
    // What the purpose needs matters more than the family
    if (purpose === 'chat' && !model.tools) score += 100
    if (isThirdParty(name)) score += 50
    return score
}

/** The model the app uses when the user leaves the choice to it. Empty when nothing fits. */
export function pickModel(installed: ModelInfo[], purpose: ModelPurpose): string {
    const candidates = purpose === 'vision' ? installed.filter(m => m.vision) : installed
    if (!candidates.length) return ''
    return [...candidates].sort((a, b) => rank(a, purpose) - rank(b, purpose) || b.size - a.size || a.name.localeCompare(b.name))[0].name
}

/** An empty setting means "choose for me" */
export function resolveModel(setting: string, installed: ModelInfo[], purpose: ModelPurpose): string {
    return setting || pickModel(installed, purpose)
}

/** Is this installed model one of the suggested ones (in any quantisation)? */
export function recommendationFor(name: string): Recommendation | null {
    const lower = name.toLowerCase()
    return RECOMMENDED.find(r => lower === r.name || lower.startsWith(`${r.name}-`)) || null
}

/** Suggested models that are not installed yet */
export function missingRecommendations(installed: ModelInfo[], purpose: ModelPurpose): Recommendation[] {
    return RECOMMENDED.filter(r => (purpose === 'chat' || r.vision) && !installed.some(m => recommendationFor(m.name) === r))
}

/** Only suggested models can be downloaded from inside the app */
export function canPull(name: string): boolean {
    return RECOMMENDED.some(r => r.name === name)
}

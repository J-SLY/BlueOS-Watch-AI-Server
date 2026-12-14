import fs from 'node:fs'
import path from 'node:path'

import { z } from 'zod'

export const Levels = ['user', 'vip', 'vvip', 'vvvip'] as const
export type Level = (typeof Levels)[number]

const modelSchema = z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
})

const providerSchema = z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    baseUrl: z.string().trim().url(),
    apiKey: z.string().default(''),
    models: z.array(modelSchema).min(1),
})

const limitsSchema = z.object({
    requestsPerMinute: z.number().int().positive(),
    requestsPerDay: z.number().int().positive(),
    tokensPerDay: z.number().int().positive(),
    maxMessages: z.number().int().positive(),
    maxInputChars: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive(),
})

const tierModelSchema = z.object({
    id: z.string().trim().min(1),
    limits: limitsSchema,
})

const tierSchema = z.object({
    models: z.array(tierModelSchema).min(1),
})

const configSchema = z.object({
    url: z.string().trim().url(),
    pay: z.object({
        url: z.string().trim().url(),
        id: z.number().int().positive(),
        key: z.object({
            public: z.string().min(1),
            private: z.string().min(1),
        }),
    }),
    product: z.object({
        vip: z.number().positive(),
        vvip: z.number().positive(),
        vvvip: z.number().positive(),
    }),
    providers: z.array(providerSchema).min(1),
    tiers: z.object({
        user: tierSchema,
        vip: tierSchema,
        vvip: tierSchema,
        vvvip: tierSchema,
    }),
})

export type ModelLimits = z.infer<typeof limitsSchema>
export type TierConfig = z.infer<typeof tierSchema>
export type ProviderConfig = z.infer<typeof providerSchema>

/** 允许在配置中用 ${ENV_NAME} 引用环境变量，避免把密钥写进文件 */
const ENV_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

function expandEnv(value: string): string {
    return value.replace(ENV_PATTERN, (_, name: string) =>
        process.env[name] ?? '',
    )
}

function readConfig(): unknown {
    const file = path.resolve(process.cwd(), 'config.json')
    let text: string
    try {
        text = fs.readFileSync(file, 'utf8')
    } catch {
        throw new Error(
            `Missing config.json at ${file}; copy config.example.json to config.json`,
        )
    }

    try {
        return JSON.parse(text)
    } catch (error) {
        throw new Error(
            `Invalid JSON in ${file}: ${
                error instanceof Error ? error.message : String(error)
            }`,
        )
    }
}

function load() {
    const parsed = configSchema.safeParse(readConfig())
    if (!parsed.success) {
        const details = parsed.error.issues
            .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
            .join('; ')
        throw new Error(`Invalid config.json: ${details}`)
    }

    const providers = parsed.data.providers.map((provider) => ({
        ...provider,
        apiKey: expandEnv(provider.apiKey),
    }))
    const providerIds = new Set<string>()
    const models = new Map<string, ResolvedModel>()

    for (const provider of providers) {
        if (providerIds.has(provider.id)) {
            throw new Error(`Duplicate provider id: ${provider.id}`)
        }
        providerIds.add(provider.id)

        for (const model of provider.models) {
            if (models.has(model.id)) {
                throw new Error(`Duplicate model id: ${model.id}`)
            }
            models.set(model.id, {
                id: model.id,
                name: model.name,
                providerId: provider.id,
                providerName: provider.name,
                baseUrl: provider.baseUrl.replace(/\/+$/, ''),
                apiKey: provider.apiKey,
            })
        }
    }

    for (const level of Levels) {
        const tier = parsed.data.tiers[level]
        const seen = new Set<string>()
        for (const entry of tier.models) {
            if (!models.has(entry.id)) {
                throw new Error(
                    `Tier "${level}" references unknown model: ${entry.id}`,
                )
            }
            if (seen.has(entry.id)) {
                throw new Error(
                    `Tier "${level}" lists model more than once: ${entry.id}`,
                )
            }
            seen.add(entry.id)
        }
    }

    return { config: { ...parsed.data, providers }, models }
}

export interface ResolvedModel {
    id: string
    name: string
    providerId: string
    providerName: string
    baseUrl: string
    apiKey: string
}

const loaded = load()

export const config = loaded.config

/** 已配置的模型目录：模型 id → 提供商与上游模型信息 */
export const modelCatalog: ReadonlyMap<string, ResolvedModel> = loaded.models

export function getTier(level: Level): TierConfig {
    return config.tiers[level]
}

/** 会员等级可用的模型 id 列表（保持配置顺序） */
export function tierModelIds(level: Level): string[] {
    return getTier(level).models.map((entry) => entry.id)
}

/** 会员等级可用的模型，含该等级下的独立限额 */
export function tierModels(level: Level) {
    return getTier(level).models.map((entry) => {
        const model = modelCatalog.get(entry.id)!
        return {
            id: model.id,
            name: model.name,
            provider: model.providerName,
            limits: entry.limits,
        }
    })
}

/** 未指定模型时使用该等级列表中的第一个模型 */
export function defaultModelId(level: Level): string {
    return tierModelIds(level)[0]
}

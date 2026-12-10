import { Model, Plugin, Provider } from "@opencode/plugin"

/**
 * Registers the Databricks AI Gateway as two opencode providers, built from
 * whatever the gateway advertises on GET /v1/models:
 *
 *   aigateway/*         Claude models, over the native Anthropic messages API
 *   aigateway-custom/*  everything else, over the OpenAI-compatible API
 *
 * Credentials come from the env vars /etc/profile.d/anthropic.sh exports
 * (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN), so this is a no-op on machines
 * without the gateway.
 */

const BASE_URL = process.env["ANTHROPIC_BASE_URL"]?.replace(/\/+$/, "")
const API_KEY = process.env["ANTHROPIC_AUTH_TOKEN"]
const HEADERS = { "x-databricks-use-coding-agent-mode": "true" }
const REFRESH_MS = 15 * 60 * 1000

interface GatewayModel {
  id: string
  display_name?: string
  type?: string
  context_length?: number | null
  max_completion_tokens?: number | null
  input_modalities?: string[] | null
  output_modalities?: string[] | null
  capabilities?: { tools?: boolean; vision?: boolean; reasoning?: boolean }
  info?: { input_cost_per_token?: number; output_cost_per_token?: number }
}

const isClaude = (m: GatewayModel) => m.id.startsWith("claude-")

const SPECS = [
  {
    id: "aigateway",
    name: "AI Gateway (Claude)",
    package: "@opencode/ai/providers/anthropic",
    match: isClaude,
    settings: {},
  },
  {
    id: "aigateway-custom",
    name: "AI Gateway (custom models)",
    package: "@opencode/ai/providers/openai-compatible",
    match: (m: GatewayModel) => !isClaude(m),
    // These models report thinking in reasoning_content rather than reasoning.
    compatibility: { reasoningField: "reasoning_content" as const },
  },
] as const

const perMillion = (perToken: number) => Math.round(perToken * 1e6 * 1e4) / 1e4

/** The gateway reports only input/output pricing; cache tiers use the vendors' published ratios. */
const costOf = (m: GatewayModel) => {
  const input = m.info?.input_cost_per_token
  const output = m.info?.output_cost_per_token
  if (!input || !output) return []
  const [read, write] = isClaude(m) ? [input * 0.1, input * 1.25] : [input, input]
  return [
    {
      input: perMillion(input),
      output: perMillion(output),
      cache: { read: perMillion(read), write: perMillion(write) },
    },
  ]
}

const toModel = (providerID: ReturnType<typeof Provider.ID.make>, m: GatewayModel) => ({
  ...Model.Info.default(providerID, Model.ID.make(m.id)),
  name: m.display_name ?? m.id,
  capabilities: {
    tools: m.capabilities?.tools ?? true,
    input: m.input_modalities?.length ? m.input_modalities : ["text"],
    output: m.output_modalities?.length ? m.output_modalities : ["text"],
    ...(m.capabilities?.reasoning ? { reasoning: { supported: true as const } } : {}),
  },
  limit: {
    context: m.context_length ?? 200_000,
    output: m.max_completion_tokens ?? 32_000,
  },
  cost: costOf(m),
})

async function discover() {
  if (!BASE_URL || !API_KEY) return []
  const response = await fetch(`${BASE_URL}/v1/models`, {
    headers: { authorization: `Bearer ${API_KEY}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`gateway /v1/models returned ${response.status}`)
  const body = (await response.json()) as { data?: GatewayModel[] }
  const available = (body.data ?? []).filter((m) => (m.type ?? "chat") === "chat")

  return SPECS.flatMap((spec) => {
    const providerID = Provider.ID.make(spec.id)
    const models = available.filter(spec.match).map((m) => toModel(providerID, m))
    if (models.length === 0) return []
    return [
      {
        info: {
          ...Provider.Info.empty(providerID),
          name: spec.name,
          activation: "enabled" as const,
          package: spec.package,
          env: ["ANTHROPIC_AUTH_TOKEN"],
          settings: { baseURL: `${BASE_URL}/v1` },
          headers: HEADERS,
          ...("compatibility" in spec ? { compatibility: spec.compatibility } : {}),
        },
        models,
      },
    ]
  })
}

export default Plugin.define({
  id: "local.aigateway",
  async setup(ctx) {
    const source = { providers: await discover().catch(() => []) }
    if (source.providers.length === 0) return
    await ctx.provider.transform((editor) => {
      source.providers.forEach((provider) => editor.add(provider))
    })
    const timer = setInterval(() => {
      void discover()
        .then(async (providers) => {
          if (providers.length === 0) return
          source.providers = providers
          await ctx.provider.reload()
        })
        .catch(() => {})
    }, REFRESH_MS)
    return () => clearInterval(timer)
  },
})

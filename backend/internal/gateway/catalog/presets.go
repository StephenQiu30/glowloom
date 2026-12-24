// Package catalog implements Glowloom's authoritative AI Gateway channel catalog,
// BeefTV-aligned presets, transaction-free live /models discovery, SKU variant
// resolution, and Redis 3-level health/quota routing.
package catalog

import (
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// BuiltinPresets returns the ordered BeefTV-aligned provider preset templates.
func BuiltinPresets() []model.ProviderPreset {
	return []model.ProviderPreset{
		{
			ID:                   "openrouter",
			Name:                 "OpenRouter",
			Subtitle:             "全球模型统一聚合 · 对话 · 图片 · 视频",
			Category:             "aggregator",
			Icon:                 "openrouter",
			APIFormat:            model.APIFormatOpenAI,
			DefaultBaseURL:       "https://openrouter.ai/api/v1",
			WebsiteURL:           "https://openrouter.ai",
			KeysURL:              "https://openrouter.ai/settings/keys",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "anthropic/claude-sonnet-5-5", LogicalCode: "anthropic/claude-sonnet-5-5", DisplayName: "Claude Sonnet 5.5", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 1000000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.1, OutputPerMillion: 10, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "openai/gpt-6.2-sol", LogicalCode: "openai/gpt-6.2-sol", DisplayName: "GPT-6.2 Sol", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 272000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.1, OutputPerMillion: 10, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "google/gemini-pro-latest", LogicalCode: "google/gemini-pro-latest", DisplayName: "Gemini Pro Latest", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 1048576, MaxOutputTokens: 65536, InputModalities: []string{"text", "image", "audio", "video"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.2, OutputPerMillion: 12, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "deepseek/deepseek-flash", LogicalCode: "deepseek/deepseek-flash", DisplayName: "DeepSeek V4.1 Flash", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 1000000, MaxOutputTokens: 384000, InputModalities: []string{"text"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 0.3, CachedPerMillion: 0.006, OutputPerMillion: 1.2, ObservedFromSource: "@earendil-works/pi-ai"}},
			},
		},
		{
			ID:                   "openai",
			Name:                 "OpenAI",
			Subtitle:             "GPT-6 / o3 对话 · GPT Image 图片 · 向量",
			Category:             "vendor",
			Icon:                 "openai",
			APIFormat:            model.APIFormatOpenAI,
			DefaultBaseURL:       "https://api.openai.com/v1",
			WebsiteURL:           "https://platform.openai.com",
			KeysURL:              "https://platform.openai.com/api-keys",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "gpt-6-luna", LogicalCode: "openai/gpt-6-luna", DisplayName: "GPT-6 Luna", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIResponses, ContextWindow: 272000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 0.1, CachedPerMillion: 0.01, OutputPerMillion: 0.5, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "gpt-6.2-sol", LogicalCode: "openai/gpt-6.2-sol", DisplayName: "GPT-6.2 Sol", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIResponses, ContextWindow: 272000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.1, OutputPerMillion: 10, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "gpt-6.3-astra", LogicalCode: "openai/gpt-6.3-astra", DisplayName: "GPT-6.3 Astra", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIResponses, ContextWindow: 272000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 8, CachedPerMillion: 0.4, OutputPerMillion: 40, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "gpt-image-2", LogicalCode: "openai/gpt-image-2", DisplayName: "GPT Image 2", Capability: model.CapabilityImage, Protocol: model.ProtocolOpenAIImage, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 5, OutputPerMillion: 30, ObservedFromSource: "https://developers.openai.com/api/docs/pricing"}},
				{ID: "gpt-image-2.5-flare", LogicalCode: "openai/gpt-image-2.5-flare", DisplayName: "GPT Image 2.5 Flare", Capability: model.CapabilityImage, Protocol: model.ProtocolOpenAIImage, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 5, OutputPerMillion: 30, ObservedFromSource: "https://developers.openai.com/api/docs/pricing"}},
				{ID: "gpt-image-2.5-sunburst", LogicalCode: "openai/gpt-image-2.5-sunburst", DisplayName: "GPT Image 2.5 Sunburst", Capability: model.CapabilityImage, Protocol: model.ProtocolOpenAIImage, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 5, OutputPerMillion: 30, ObservedFromSource: "https://developers.openai.com/api/docs/pricing"}},
				{ID: "gpt-image-2.6-flare", LogicalCode: "openai/gpt-image-2.6-flare", DisplayName: "GPT Image 2.6 Flare", Capability: model.CapabilityImage, Protocol: model.ProtocolOpenAIImage, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 5, OutputPerMillion: 30, ObservedFromSource: "https://developers.openai.com/api/docs/pricing"}},
				{ID: "gpt-image-2.6-sunburst", LogicalCode: "openai/gpt-image-2.6-sunburst", DisplayName: "GPT Image 2.6 Sunburst", Capability: model.CapabilityImage, Protocol: model.ProtocolOpenAIImage, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 5, OutputPerMillion: 30, ObservedFromSource: "https://developers.openai.com/api/docs/pricing"}},
				{ID: "text-embedding-3-large", LogicalCode: "openai/text-embedding-3-large", DisplayName: "Text Embedding 3 Large", Capability: model.CapabilityEmbedding, Protocol: model.ProtocolOpenAIEmbedding, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 0.13, ObservedFromSource: "@earendil-works/pi-ai"}},
			},
		},
		{
			ID:                   "anthropic",
			Name:                 "Anthropic",
			Subtitle:             "Claude 5.5 / 4.6 原生 Messages API · 思考与缓存",
			Category:             "vendor",
			Icon:                 "anthropic",
			APIFormat:            model.APIFormatAnthropic,
			DefaultBaseURL:       "https://api.anthropic.com",
			WebsiteURL:           "https://console.anthropic.com",
			KeysURL:              "https://console.anthropic.com/settings/keys",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "claude-opus-5-5", LogicalCode: "anthropic/claude-opus-5-5", DisplayName: "Claude Opus 5.5", Capability: model.CapabilityChat, Protocol: model.ProtocolAnthropic, ContextWindow: 1000000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, ReasoningEfforts: []string{"low", "medium", "high"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 4, CachedPerMillion: 0.2, OutputPerMillion: 20, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "claude-sonnet-5-5", LogicalCode: "anthropic/claude-sonnet-5-5", DisplayName: "Claude Sonnet 5.5", Capability: model.CapabilityChat, Protocol: model.ProtocolAnthropic, ContextWindow: 1000000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, ReasoningEfforts: []string{"low", "medium", "high"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.1, OutputPerMillion: 10, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "claude-sonnet-4-6", LogicalCode: "anthropic/claude-sonnet-4-6", DisplayName: "Claude Sonnet 4.6", Capability: model.CapabilityChat, Protocol: model.ProtocolAnthropic, ContextWindow: 1000000, MaxOutputTokens: 128000, InputModalities: []string{"text", "image"}, ReasoningEfforts: []string{"low", "medium", "high"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 3, CachedPerMillion: 0.3, OutputPerMillion: 15, ObservedFromSource: "@earendil-works/pi-ai"}},
			},
		},
		{
			ID:                   "gemini",
			Name:                 "Google Gemini",
			Subtitle:             "Gemini Pro / Flash 原生多模态 · 长上下文",
			Category:             "vendor",
			Icon:                 "gemini",
			APIFormat:            model.APIFormatGemini,
			DefaultBaseURL:       "https://generativelanguage.googleapis.com",
			WebsiteURL:           "https://aistudio.google.com",
			KeysURL:              "https://aistudio.google.com/apikey",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "gemini-pro-latest", LogicalCode: "google/gemini-pro-latest", DisplayName: "Gemini Pro Latest", Capability: model.CapabilityChat, Protocol: model.ProtocolGemini, ContextWindow: 1048576, MaxOutputTokens: 65536, InputModalities: []string{"text", "image", "audio", "video"}, ReasoningEfforts: []string{"low", "medium", "high"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 2, CachedPerMillion: 0.2, OutputPerMillion: 12, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "gemini-flash-latest", LogicalCode: "google/gemini-flash-latest", DisplayName: "Gemini Flash Latest", Capability: model.CapabilityChat, Protocol: model.ProtocolGemini, ContextWindow: 1048576, MaxOutputTokens: 65536, InputModalities: []string{"text", "image", "audio", "video"}, ReasoningEfforts: []string{"none", "low", "medium", "high"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 1.5, CachedPerMillion: 0.15, OutputPerMillion: 9, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "gemini-flash-lite-latest", LogicalCode: "google/gemini-flash-lite-latest", DisplayName: "Gemini Flash-Lite Latest", Capability: model.CapabilityChat, Protocol: model.ProtocolGemini, ContextWindow: 1048576, MaxOutputTokens: 65536, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 0.25, CachedPerMillion: 0.025, OutputPerMillion: 1.5, ObservedFromSource: "@earendil-works/pi-ai"}},
			},
		},
		{
			ID:                   "deepseek",
			Name:                 "DeepSeek",
			Subtitle:             "DeepSeek V4.1 Flash / V4 Pro 官方直连",
			Category:             "vendor",
			Icon:                 "deepseek",
			APIFormat:            model.APIFormatOpenAI,
			DefaultBaseURL:       "https://api.deepseek.com/v1",
			WebsiteURL:           "https://platform.deepseek.com",
			KeysURL:              "https://platform.deepseek.com/api_keys",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "deepseek-flash", LogicalCode: "deepseek/deepseek-flash", DisplayName: "DeepSeek V4.1 Flash", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 1000000, MaxOutputTokens: 384000, InputModalities: []string{"text"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 0.3, CachedPerMillion: 0.006, OutputPerMillion: 1.2, ObservedFromSource: "@earendil-works/pi-ai"}},
				{ID: "deepseek-v4-pro", LogicalCode: "deepseek/deepseek-v4-pro", DisplayName: "DeepSeek V4 Pro", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 1000000, MaxOutputTokens: 384000, InputModalities: []string{"text"}, SupportsTools: true, SupportsStreaming: true, Source: "curated", PriceReference: &model.PriceSpec{Currency: "USD", InputPerMillion: 1.32, CachedPerMillion: 0.044, OutputPerMillion: 3.96, ObservedFromSource: "@earendil-works/pi-ai"}},
			},
		},
		{
			ID:                   "volcengine_ark",
			Name:                 "火山方舟",
			Subtitle:             "豆包文本 · Seedream 图片 · Seedance 视频 · 向量",
			Category:             "vendor",
			Icon:                 "volcengine_ark",
			APIFormat:            model.APIFormatVolcengineArk,
			DefaultBaseURL:       "https://ark.cn-beijing.volces.com/api/v3",
			WebsiteURL:           "https://console.volcengine.com/ark",
			KeysURL:              "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "doubao-seed-1-6-250615", LogicalCode: "volcengine/doubao-seed-1.6", DisplayName: "豆包 Seed 1.6", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 256000, MaxOutputTokens: 32768, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated"},
				{ID: "doubao-embedding-vision-250615", LogicalCode: "volcengine/doubao-embedding-vision", DisplayName: "豆包多模态向量", Capability: model.CapabilityEmbedding, Protocol: model.ProtocolArkEmbedding, Source: "curated"},
			},
		},
		{
			ID:                   "volcengine_speech",
			Name:                 "豆包语音",
			Subtitle:             "TTS 2.0 流式合成 · 音频生成",
			Category:             "vendor",
			Icon:                 "volcengine_speech",
			APIFormat:            model.APIFormatVolcengineSpeech,
			DefaultBaseURL:       "https://openspeech.bytedance.com/api/v3",
			AuthMode:             "api_key",
			SupportsLiveFetch:    false,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "seed-tts-2.0", LogicalCode: "volcengine/seed-tts-2.0", DisplayName: "豆包语音合成 2.0", Capability: model.CapabilityAudio, Protocol: model.ProtocolVolcengineSpeech, Source: "curated"},
				{ID: "seed-audio-1.0", LogicalCode: "volcengine/seed-audio-1.0", DisplayName: "豆包音频生成 1.0", Capability: model.CapabilityAudio, Protocol: model.ProtocolVolcengineSpeech, Source: "curated"},
			},
		},
		{
			ID:                   "volcengine_music",
			Name:                 "火山音乐",
			Subtitle:             "BGM / 歌曲生成（AK/SK 鉴权）",
			Category:             "vendor",
			Icon:                 "volcengine_music",
			APIFormat:            model.APIFormatVolcengineMusic,
			DefaultBaseURL:       "https://open.volcengineapi.com",
			AuthMode:             "ak_sk",
			SupportsLiveFetch:    false,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "bgm-v5.0", LogicalCode: "volcengine/music-v5.0", DisplayName: "火山音乐 v5.0", Capability: model.CapabilityAudio, Protocol: model.ProtocolVolcengineMusic, Source: "curated"},
			},
		},
		{
			ID:                   "volcengine_avatar",
			Name:                 "火山数字人",
			Subtitle:             "数字人视频生成",
			Category:             "vendor",
			Icon:                 "volcengine_avatar",
			APIFormat:            model.APIFormatVolcengineAvatar,
			DefaultBaseURL:       "https://openapi.cv.volces.com",
			AuthMode:             "api_key",
			SupportsLiveFetch:    false,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "jimeng_dream_actor_m1_gen_video_cv", LogicalCode: "volcengine/dream-actor-m1", DisplayName: "火山数字人 M1", Capability: model.CapabilityVideo, Protocol: model.ProtocolVolcengineAvatar, Source: "curated"},
			},
		},
		{
			ID:                   "volcengine_motion",
			Name:                 "火山动作模仿",
			Subtitle:             "动作驱动视频生成",
			Category:             "vendor",
			Icon:                 "volcengine_motion",
			APIFormat:            model.APIFormatVolcengineMotion,
			DefaultBaseURL:       "https://openapi.cv.volces.com",
			AuthMode:             "api_key",
			SupportsLiveFetch:    false,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "jimeng_realman_avatar_picture_omni_v15", LogicalCode: "volcengine/motion-omni-v15", DisplayName: "火山动作模仿 v1.5", Capability: model.CapabilityVideo, Protocol: model.ProtocolVolcengineMotion, Source: "curated"},
			},
		},
		{
			ID:                   "vercel",
			Name:                 "Vercel AI Gateway",
			Subtitle:             "统一多厂商路由 · 对话 · 图片",
			Category:             "aggregator",
			Icon:                 "vercel",
			APIFormat:            model.APIFormatOpenAI,
			DefaultBaseURL:       "https://ai-gateway.vercel.sh/v1",
			WebsiteURL:           "https://vercel.com/ai-gateway",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "anthropic/claude-sonnet-4", LogicalCode: "anthropic/claude-sonnet-4", DisplayName: "Claude Sonnet 4", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 200000, MaxOutputTokens: 64000, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated"},
				{ID: "openai/gpt-4o", LogicalCode: "openai/gpt-4o", DisplayName: "GPT-4o", Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, ContextWindow: 128000, MaxOutputTokens: 16384, InputModalities: []string{"text", "image"}, SupportsTools: true, SupportsStreaming: true, Source: "curated"},
				{ID: "google/imagen-4.0-generate-001", LogicalCode: "google/imagen-4", DisplayName: "Imagen 4", Capability: model.CapabilityImage, Protocol: model.ProtocolVercelImage, Source: "curated"},
			},
		},
		{
			ID:                   "byteplus",
			Name:                 "BytePlus",
			Subtitle:             "海外火山方舟 · 对话 · 图片 · 视频",
			Category:             "vendor",
			Icon:                 "byteplus",
			APIFormat:            model.APIFormatVolcengineArk,
			DefaultBaseURL:       "https://ark.ap-southeast.bytepluses.com/api/v3",
			AuthMode:             "api_key",
			SupportsLiveFetch:    false,
			SupportsManualModels: true,
			CuratedModels: []model.CatalogModel{
				{ID: "seedream-3-0-t2i-250415", LogicalCode: "byteplus/seedream-3.0", DisplayName: "BytePlus Seedream 3.0", Capability: model.CapabilityImage, Protocol: model.ProtocolBytePlusImage, Source: "curated"},
				{ID: "seedance-1-0-pro-250528", LogicalCode: "byteplus/seedance-1.0-pro", DisplayName: "BytePlus Seedance 1.0 Pro", Capability: model.CapabilityVideo, Protocol: model.ProtocolBytePlusVideo, Source: "curated"},
			},
		},
		{
			ID:                   "compatible",
			Name:                 "第三方模型服务",
			Subtitle:             "任意 OpenAI 兼容 API · 中转站 · 自建推理",
			Category:             "custom",
			Icon:                 "compatible",
			APIFormat:            model.APIFormatOpenAI,
			DefaultBaseURL:       "",
			AuthMode:             "api_key",
			SupportsLiveFetch:    true,
			SupportsManualModels: true,
		},
	}
}

// FindPreset returns a built-in preset by ID.
func FindPreset(id string) (model.ProviderPreset, bool) {
	target := strings.ToLower(strings.TrimSpace(id))
	for _, p := range BuiltinPresets() {
		if p.ID == target {
			return p, true
		}
	}
	return model.ProviderPreset{}, false
}

// InferCapability guesses the primary modality from an upstream model ID and optional hint.
func InferCapability(upstreamID, hint string) model.Capability {
	h := strings.ToLower(strings.TrimSpace(hint))
	switch h {
	case "chat", "text", "llm", "text.generate":
		return model.CapabilityChat
	case "embedding", "embeddings", "text.embed", "embedding.generate":
		return model.CapabilityEmbedding
	case "image", "image.generate":
		return model.CapabilityImage
	case "video", "video.generate":
		return model.CapabilityVideo
	case "audio", "tts", "speech", "music", "audio.generate":
		return model.CapabilityAudio
	}
	id := strings.ToLower(strings.TrimSpace(upstreamID))
	switch {
	case strings.Contains(id, "embed"):
		return model.CapabilityEmbedding
	case strings.Contains(id, "seedance") || strings.Contains(id, "sora") || strings.Contains(id, "veo") ||
		strings.Contains(id, "kling") || strings.Contains(id, "wan2") || strings.Contains(id, "video") ||
		strings.Contains(id, "dream_actor") || strings.Contains(id, "avatar"):
		return model.CapabilityVideo
	case strings.Contains(id, "seedream") || strings.Contains(id, "gpt-image") || strings.Contains(id, "dall-e") ||
		strings.Contains(id, "imagen") || strings.Contains(id, "flux") || strings.Contains(id, "midjourney") ||
		strings.Contains(id, "t2i"):
		return model.CapabilityImage
	case strings.Contains(id, "tts") || strings.Contains(id, "speech") || strings.Contains(id, "music") ||
		strings.Contains(id, "bgm") || strings.Contains(id, "seed-audio"):
		return model.CapabilityAudio
	default:
		return model.CapabilityChat
	}
}

// DefaultProtocolFor derives the concrete execution protocol for a channel + capability.
func DefaultProtocolFor(presetID string, format model.APIFormat, capability model.Capability) model.Protocol {
	preset := strings.ToLower(strings.TrimSpace(presetID))
	switch capability {
	case model.CapabilityEmbedding:
		if format == model.APIFormatVolcengineArk || preset == "volcengine_ark" {
			return model.ProtocolArkEmbedding
		}
		return model.ProtocolOpenAIEmbedding
	case model.CapabilityImage:
		switch {
		case preset == "openrouter":
			return model.ProtocolOpenRouterImage
		case preset == "vercel":
			return model.ProtocolVercelImage
		case preset == "byteplus":
			return model.ProtocolBytePlusImage
		case format == model.APIFormatVolcengineArk || preset == "volcengine_ark":
			return model.ProtocolArkImage
		default:
			return model.ProtocolOpenAIImage
		}
	case model.CapabilityVideo:
		switch {
		case format == model.APIFormatVolcengineAvatar || preset == "volcengine_avatar":
			return model.ProtocolVolcengineAvatar
		case format == model.APIFormatVolcengineMotion || preset == "volcengine_motion":
			return model.ProtocolVolcengineMotion
		case preset == "openrouter":
			return model.ProtocolOpenRouterVideo
		case preset == "byteplus":
			return model.ProtocolBytePlusVideo
		default:
			return model.ProtocolArkVideo
		}
	case model.CapabilityAudio:
		switch {
		case format == model.APIFormatVolcengineMusic || preset == "volcengine_music":
			return model.ProtocolVolcengineMusic
		case format == model.APIFormatVolcengineSpeech || preset == "volcengine_speech":
			return model.ProtocolVolcengineSpeech
		default:
			return model.ProtocolArkAudio
		}
	default:
		switch format {
		case model.APIFormatAnthropic:
			return model.ProtocolAnthropic
		case model.APIFormatGemini:
			return model.ProtocolGemini
		default:
			return model.ProtocolOpenAIChat
		}
	}
}

// CanonicalLogicalCode normalizes a model ID into an OpenRouter-style logical code
// (e.g. "anthropic/claude-sonnet-4" or "openai/gpt-4o") so multiple channels offering
// the same model naturally pool into one logical model.
func CanonicalLogicalCode(presetID, upstreamID string) string {
	id := strings.TrimSpace(upstreamID)
	if id == "" {
		return ""
	}
	if strings.Contains(id, "/") {
		return id
	}
	// Preserve the two historical logical codes when an existing channel
	// refreshes its models. Listing and retirement belong to the catalog.
	if presetID == "volcengine_ark" {
		switch id {
		case "doubao-seedream-5-5-261028":
			return "volcengine/seedream-5.5"
		case "doubao-seedance-2-0-260128":
			return "volcengine/seedance-2.0"
		}
	}
	if preset, ok := FindPreset(presetID); ok {
		for _, curated := range preset.CuratedModels {
			if strings.EqualFold(curated.ID, id) && curated.LogicalCode != "" {
				return curated.LogicalCode
			}
		}
	}
	lower := strings.ToLower(id)
	switch {
	case strings.HasPrefix(lower, "claude-"):
		return "anthropic/" + id
	case strings.HasPrefix(lower, "gpt-") || strings.HasPrefix(lower, "o1") || strings.HasPrefix(lower, "o3") || strings.HasPrefix(lower, "o4") || strings.HasPrefix(lower, "text-embedding-"):
		return "openai/" + id
	case strings.HasPrefix(lower, "gemini-"):
		return "google/" + id
	case strings.HasPrefix(lower, "deepseek-"):
		return "deepseek/" + id
	case strings.HasPrefix(lower, "doubao-") || strings.HasPrefix(lower, "seed"):
		if presetID == "byteplus" {
			return "byteplus/" + id
		}
		return "volcengine/" + id
	}
	prefix := strings.TrimSpace(presetID)
	if prefix == "" || prefix == "compatible" || prefix == "openrouter" || prefix == "vercel" {
		return id
	}
	return prefix + "/" + id
}

// EnrichCatalogModel decorates a discovered model with built-in reference metadata without ever blocking it.
func EnrichCatalogModel(presetID string, format model.APIFormat, item model.CatalogModel) model.CatalogModel {
	if item.Capability == "" {
		item.Capability = InferCapability(item.ID, "")
	}
	if item.Protocol == "" {
		item.Protocol = DefaultProtocolFor(presetID, format, item.Capability)
	}
	if item.LogicalCode == "" {
		item.LogicalCode = CanonicalLogicalCode(presetID, item.ID)
	}
	if item.DisplayName == "" {
		item.DisplayName = item.ID
	}
	if item.Capability == model.CapabilityChat {
		item.SupportsStreaming = true
	}
	if preset, ok := FindPreset(presetID); ok {
		if item.Icon == "" {
			item.Icon = preset.Icon
		}
		for _, curated := range preset.CuratedModels {
			if strings.EqualFold(curated.ID, item.ID) || strings.EqualFold(curated.LogicalCode, item.LogicalCode) {
				if item.DisplayName == item.ID && curated.DisplayName != "" {
					item.DisplayName = curated.DisplayName
				}
				if item.ContextWindow == 0 {
					item.ContextWindow = curated.ContextWindow
				}
				if item.MaxOutputTokens == 0 {
					item.MaxOutputTokens = curated.MaxOutputTokens
				}
				if len(item.InputModalities) == 0 {
					item.InputModalities = curated.InputModalities
				}
				if len(item.ReasoningEfforts) == 0 {
					item.ReasoningEfforts = curated.ReasoningEfforts
				}
				if !item.SupportsTools {
					item.SupportsTools = curated.SupportsTools
				}
				if item.PriceReference == nil {
					item.PriceReference = curated.PriceReference
				}
				break
			}
		}
	}
	return item
}

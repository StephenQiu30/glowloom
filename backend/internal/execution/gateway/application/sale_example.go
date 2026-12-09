package application

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// SaleExample is illustrative usage priced against the frozen candidate contract.
type SaleExample struct {
	Label   string `json:"label"`
	Credits int64  `json:"credits"`
}

// OnboardingSaleExample uses the normal sale calculation without reserving credits.
func OnboardingSaleExample(model domain.Model) *SaleExample {
	label, usage := exampleUsage(model)
	if label == "" {
		return nil
	}
	if tariff := model.Price.TextTariff; tariff != nil && tariff.Schedule != "" {
		date := tariff.Observed
		if model.Price.Source != nil && model.Price.Source.ObservedOn != "" {
			date = model.Price.Source.ObservedOn
		}
		// A documented date and local time give historical previews the same tariff band on replay.
		observed, err := time.Parse(time.DateOnly, date)
		if err != nil {
			return nil
		}
		at := observed.Add(2 * time.Hour) // 10:00 in Beijing.
		usage.BillingStartedAt, usage.BillingReceivedAt = at, at
		label += "（北京时间 " + date + " 10:00）"
	}
	amount, err := model.Price.Cost(usage)
	if err != nil {
		return nil
	}
	credits, err := domain.Credits(amount)
	if err != nil {
		return nil
	}
	return &SaleExample{Label: label, Credits: credits}
}

func exampleUsage(model domain.Model) (string, domain.Usage) {
	price := model.Price
	if tariff := price.MediaTariff; tariff != nil {
		switch tariff.Meter {
		case domain.ReportedImageAmount:
			return "供应商回执金额 0.10 美元", domain.Usage{ProviderAmount: "0.10"}
		case domain.ImageTokens:
			return "文本输入 100 Token、图像输出 1000 Token", domain.Usage{Input: 100, Output: 1000}
		case domain.ArkImagePixels:
			return "1 张 1024 × 1024 图像、无参考图", domain.Usage{ImagePixels: [32]int64{1024 * 1024}}
		case domain.OutputVideoSeconds:
			seconds := min(5, tariff.MaxQuantity)
			return fmt.Sprintf("交付视频 %d 秒", seconds), domain.Usage{VideoDurationMS: seconds * 1000}
		case domain.ArkAudioDuration:
			return "原始音频 10 秒", domain.Usage{AudioMode: model.Modes[0], AudioDurationMS: 10000}
		case domain.OriginalAudioSeconds:
			seconds := min(10, tariff.MaxQuantity)
			return fmt.Sprintf("原始音频 %d 秒", seconds), domain.Usage{OriginalSeconds: json.Number(strconv.FormatInt(seconds, 10))}
		case domain.SpeechCharacters:
			chars := min(1000, tariff.MaxQuantity)
			return fmt.Sprintf("合成文本 %d 字符", chars), domain.Usage{Characters: chars}
		}
		return "", domain.Usage{}
	}
	if model.VideoMetering != nil {
		tokens := min(max(100000, model.VideoMetering.MinimumTokens), model.MaxOutput)
		return fmt.Sprintf("视频计费用量 %d Token", tokens), domain.Usage{Output: tokens}
	}
	if price.TextTariff == nil && price.Input == 0 && price.CacheRead == 0 && price.CacheWrite == 0 && price.Output == 0 {
		return "1 次调用", domain.Usage{}
	}
	input := min(1000, model.MaxInput)
	if model.Protocol == domain.EmbeddingProtocol {
		return fmt.Sprintf("向量输入 %d Token", input), domain.Usage{Input: input}
	}
	output := min(1000, model.MaxOutput)
	return fmt.Sprintf("未缓存输入 %d Token、普通输出 %d Token", input, output), domain.Usage{Input: input, Output: output}
}

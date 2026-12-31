package catalog_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/pricevalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

func TestPriceRuleValidatorChecksBillableRuleShape(t *testing.T) {
	validator, err := pricevalidation.NewValidator()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name  string
		unit  domain.PriceUnit
		rule  string
		valid bool
	}{
		{"image base and coefficients", domain.PricePerImage, `{"base_micros":1000,"by_resolution":{"1080p":1.5},"by_mode":{"image2image":0.75}}`, true},
		{"free request", domain.PricePerRequest, `{"base_micros":0}`, true},
		{"second base", domain.PricePerSecond, `{"base_micros":123456}`, true},
		{"character base", domain.PricePer1KChars, `{"base_micros":9007199254740991}`, true},
		{"DeepSeek annual time tariff", domain.PricePer1KTokens, `{"input_micros_per_1k":2000,"cached_input_micros_per_1k":40,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_2026"}`, true},
		{"DeepSeek reviewed calendar through 2027", domain.PricePer1KTokens, `{"input_micros_per_1k":2000,"cached_input_micros_per_1k":40,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_through_2027"}`, true},
		{"unreviewed time tariff", domain.PricePer1KTokens, `{"input_micros_per_1k":2000,"cached_input_micros_per_1k":40,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_2027"}`, false},
		{"null time tariff", domain.PricePer1KTokens, `{"input_micros_per_1k":2000,"cached_input_micros_per_1k":40,"output_micros_per_1k":8000,"time_pricing":null}`, false},
		{"time tariff needs cache price", domain.PricePer1KTokens, `{"input_micros_per_1k":2000,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_2026"}`, false},
		{"time tariff rejects video", domain.PricePer1KTokens, `{"input_micros_per_1k":0,"cached_input_micros_per_1k":0,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_2026"}`, false},
		{"cached input rate", domain.PricePer1KTokens, `{"input_micros_per_1k":1000,"cached_input_micros_per_1k":100,"output_micros_per_1k":2000}`, true},
		{"invalid cache rate", domain.PricePer1KTokens, `{"input_micros_per_1k":1000,"cached_input_micros_per_1k":1001,"output_micros_per_1k":2000}`, false},
		{"video output rate and resolution", domain.PricePer1KTokens, `{"input_micros_per_1k":0,"output_micros_per_1k":1000,"by_resolution":{"480p":70}}`, true},
		{"image reference contract", domain.PricePerImage, `{"base_micros":300000,"free_reference_images":1,"reference_image_micros":20000,"reference_scope":"per_task"}`, true},
		{"reference contract missing free count", domain.PricePerImage, `{"base_micros":300000,"reference_image_micros":20000,"reference_scope":"per_task"}`, false},
		{"token input only", domain.PricePer1KTokens, `{"input_micros_per_1k":25,"output_micros_per_1k":0}`, true},
		{"token output only", domain.PricePer1KTokens, `{"input_micros_per_1k":0,"output_micros_per_1k":80}`, true},
		{"missing base", domain.PricePerImage, `{}`, false},
		{"negative base", domain.PricePerImage, `{"base_micros":-1}`, false},
		{"fractional base", domain.PricePerImage, `{"base_micros":1.5}`, false},
		{"decimal spelling of integer", domain.PricePerImage, `{"base_micros":1.0}`, false},
		{"exponent spelling of integer", domain.PricePerImage, `{"base_micros":1e3}`, false},
		{"huge zero exponent", domain.PricePerImage, `{"base_micros":0e` + strings.Repeat("9", 50) + `}`, false},
		{"long fractional integer", domain.PricePerImage, `{"base_micros":1.` + strings.Repeat("0", 20000) + `}`, false},
		{"unsafe integer", domain.PricePerImage, `{"base_micros":9007199254740992}`, false},
		{"wrong base type", domain.PricePerImage, `{"base_micros":"1000"}`, false},
		{"unknown field", domain.PricePerImage, `{"base_micros":1000,"discount":0.5}`, false},
		{"token field on image", domain.PricePerImage, `{"base_micros":1000,"input_micros_per_1k":10}`, false},
		{"duplicate root field", domain.PricePerImage, `{"base_micros":1000,"base_micros":1}`, false},
		{"empty coefficient key", domain.PricePerImage, `{"base_micros":1000,"by_mode":{" ":1.2}}`, false},
		{"zero coefficient", domain.PricePerImage, `{"base_micros":1000,"by_resolution":{"1080p":0}}`, false},
		{"negative coefficient", domain.PricePerImage, `{"base_micros":1000,"by_mode":{"image2image":-0.5}}`, false},
		{"wrong coefficient type", domain.PricePerImage, `{"base_micros":1000,"by_mode":{"image2image":"1.5"}}`, false},
		{"nonfinite coefficient", domain.PricePerImage, `{"base_micros":1000,"by_mode":{"image2image":1e999}}`, false},
		{"duplicate coefficient key", domain.PricePerImage, `{"base_micros":1000,"by_mode":{"image2image":1,"image2image":2}}`, false},
		{"token missing output", domain.PricePer1KTokens, `{"input_micros_per_1k":25}`, false},
		{"token zero rates", domain.PricePer1KTokens, `{"input_micros_per_1k":0,"output_micros_per_1k":0}`, false},
		{"token unsafe rate", domain.PricePer1KTokens, `{"input_micros_per_1k":9007199254740992,"output_micros_per_1k":1}`, false},
		{"token with base", domain.PricePer1KTokens, `{"base_micros":1000,"input_micros_per_1k":1,"output_micros_per_1k":1}`, false},
		{"token with coefficient", domain.PricePer1KTokens, `{"input_micros_per_1k":1,"output_micros_per_1k":1,"by_mode":{"chat":2}}`, false},
		{"token with multiplier and credit ratio string", domain.PricePer1KTokens, `{"input_micros_per_1k":25,"output_micros_per_1k":50,"markup_multiplier":"1.0","credit_ratio":"10.0"}`, true},
		{"token with numeric multiplier", domain.PricePer1KTokens, `{"input_micros_per_1k":25,"output_micros_per_1k":50,"markup_multiplier":1.25}`, true},
		{"image with multiplier and credit ratio", domain.PricePerImage, `{"base_micros":1000,"markup_multiplier":"1.5","credit_ratio":"10"}`, true},
		{"token with zero multiplier", domain.PricePer1KTokens, `{"input_micros_per_1k":25,"output_micros_per_1k":50,"markup_multiplier":0}`, false},
		{"token with negative multiplier", domain.PricePer1KTokens, `{"input_micros_per_1k":25,"output_micros_per_1k":50,"markup_multiplier":-1.0}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			price := validPriceVersion(uuid.New())
			price.Unit = tc.unit
			price.Rule = json.RawMessage(tc.rule)
			err := validator.Validate(price)
			if tc.valid && err != nil {
				t.Fatalf("valid price rule rejected: %v", err)
			}
			if !tc.valid && !errors.Is(err, pricevalidation.ErrInvalidConfiguration) {
				t.Fatalf("invalid price rule accepted: %v", err)
			}
		})
	}
}

func TestPriceRuleValidatorChecksVersionedCurrencyRate(t *testing.T) {
	validator, err := pricevalidation.NewValidator()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name     string
		currency string
		rate     string
		valid    bool
	}{
		{"CNY implicit parity", "CNY", "", true},
		{"CNY explicit parity", "CNY", "1.000000", true},
		{"CNY wrong parity", "CNY", "1.01", false},
		{"USD versioned rate", "USD", "7.123456", true},
		{"USD missing rate", "USD", "", false},
		{"USD zero rate", "USD", "0", false},
		{"USD negative rate", "USD", "-2", false},
		{"USD imprecise rate", "USD", "7.1234567", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			price := validPriceVersion(uuid.New())
			price.Currency, price.FXRateToCNY = tc.currency, tc.rate
			err := validator.Validate(price)
			if tc.valid && err != nil {
				t.Fatalf("valid versioned rate rejected: %v", err)
			}
			if !tc.valid && !errors.Is(err, pricevalidation.ErrInvalidConfiguration) {
				t.Fatalf("invalid versioned rate accepted: %v", err)
			}
		})
	}
}

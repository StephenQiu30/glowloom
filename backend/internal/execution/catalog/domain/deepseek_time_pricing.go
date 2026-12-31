package domain

import "time"

// DeepSeekCN2026 identifies the reviewed Beijing-time tariff and holiday
// calendar. Keep historical identifiers unchanged when adding a later year.
const DeepSeekCN2026 = "deepseek_cn_2026"

// DeepSeekOffPeak2026 applies the supplier's weekday hours and the State
// Council's 2026 holiday notice. Adjusted working weekends remain off-peak.
// An unreviewed year is unknown, never silently treated as an ordinary weekday.
func DeepSeekOffPeak2026(at time.Time) (bool, error) {
	beijing := at.UTC().Add(8 * time.Hour)
	if at.IsZero() || beijing.Year() != 2026 {
		return false, ErrInvalidPriceRule
	}
	date := int(beijing.Month())*100 + beijing.Day()
	holiday := date >= 101 && date <= 103 || date >= 215 && date <= 223 ||
		date >= 404 && date <= 406 || date >= 501 && date <= 505 ||
		date >= 619 && date <= 621 || date >= 925 && date <= 927 ||
		date >= 1001 && date <= 1007
	return deepSeekOffPeak(beijing, holiday), nil
}

// DeepSeekCNThrough2027 extends only new snapshots. The 2026 contract remains closed.
const DeepSeekCNThrough2027 = "deepseek_cn_through_2027"

// DeepSeekOffPeakThrough2027 uses 国办发明电〔2026〕10号 for the new year.
// https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm
func DeepSeekOffPeakThrough2027(at time.Time) (bool, error) {
	beijing := at.UTC().Add(8 * time.Hour)
	if beijing.Year() != 2027 {
		return DeepSeekOffPeak2026(at)
	}
	date := int(beijing.Month())*100 + beijing.Day()
	holiday := date >= 101 && date <= 103 || date >= 205 && date <= 213 ||
		date >= 403 && date <= 405 || date >= 501 && date <= 505 ||
		date == 609 || date == 915 || date >= 1001 && date <= 1007
	return deepSeekOffPeak(beijing, holiday), nil
}

func deepSeekOffPeak(beijing time.Time, holiday bool) bool {
	if holiday || beijing.Weekday() == time.Saturday || beijing.Weekday() == time.Sunday {
		return true
	}
	hour := beijing.Hour()
	return hour < 9 || hour >= 12 && hour < 14 || hour >= 18
}

// IsDeepSeekCalendar accepts only the reviewed snapshot identifiers.
func IsDeepSeekCalendar(schedule string) bool {
	return schedule == DeepSeekCN2026 || schedule == DeepSeekCNThrough2027
}

// DeepSeekOffPeak resolves the calendar frozen on the quote or release.
// A new schedule must never extend the executable lifetime of older snapshots.
func DeepSeekOffPeak(schedule string, at time.Time) (bool, error) {
	switch schedule {
	case DeepSeekCN2026:
		return DeepSeekOffPeak2026(at)
	case DeepSeekCNThrough2027:
		return DeepSeekOffPeakThrough2027(at)
	default:
		return false, ErrInvalidPriceRule
	}
}

package domain

// ReminderSettings are the account's additional prompts before generation.
type ReminderSettings struct {
	ReferenceVideo  bool   `json:"reference_video"`
	ModelChange     bool   `json:"model_change"`
	CreditMode      string `json:"credit_mode"`
	CreditThreshold int32  `json:"credit_threshold"`
	Revision        int64  `json:"revision"`
}

// DefaultReminderSettings returns the initial reminder preferences for an account.
func DefaultReminderSettings() ReminderSettings {
	return ReminderSettings{ReferenceVideo: true, ModelChange: true, CreditMode: "threshold", CreditThreshold: 450}
}

// Validate checks the credit reminder mode, threshold, and revision.
func (s ReminderSettings) Validate() error {
	if s.Revision < 0 || s.CreditThreshold < 1 || (s.CreditMode != "threshold" && s.CreditMode != "off") {
		return ErrInvalid
	}
	return nil
}

// Reasons evaluates server-observed generation facts. Reminder preferences
// never grant execution or substitute for an existing approval.
func (s ReminderSettings) Reasons(quotedCredits int64, referenceVideo, modelChange bool) []string {
	var reasons []string
	if referenceVideo && s.ReferenceVideo {
		reasons = append(reasons, "reference_video")
	}
	if modelChange && s.ModelChange {
		reasons = append(reasons, "model_change")
	}
	if s.CreditMode == "threshold" && quotedCredits >= int64(s.CreditThreshold) {
		reasons = append(reasons, "credit_threshold")
	}
	return reasons
}

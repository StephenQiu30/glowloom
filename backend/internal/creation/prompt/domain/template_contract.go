package domain

// Template compilation policies are persisted in version 1 quote evidence.
const (
	TemplateCompiled    = "compiled"
	TemplateBypassVideo = "bypass_video"
)

// TemplateContract describes the runtime constraints of a prompt operation.
type TemplateContract struct {
	Capability      string
	Policy          string
	RequiresOutline bool
}

// TemplateContractV1 returns the fixed contract used by version 1 baselines and
// quote evidence. Historical evidence does not depend on current template text.
func TemplateContractV1(operation string) (TemplateContract, bool) {
	switch operation {
	case operationChapterAssetsExtract, operationCharacterExtract, operationStoryboardPlan, operationStoryboardRepair, operationSkillDraft:
		return TemplateContract{Capability: "text.structured", Policy: TemplateCompiled}, true
	case operationShortDramaOutline:
		return TemplateContract{Capability: "text.structured", Policy: TemplateCompiled, RequiresOutline: true}, true
	case operationCharacterTurnaround, operationStoryboardFirstFrame:
		return TemplateContract{Capability: "image.generate", Policy: TemplateCompiled}, true
	case operationStoryboardVideo:
		return TemplateContract{Capability: "video.generate", Policy: TemplateBypassVideo}, true
	default:
		return TemplateContract{}, false
	}
}

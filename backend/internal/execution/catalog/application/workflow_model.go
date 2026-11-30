package application

// WorkflowProvider describes the provider for a frozen model version. It
// contains the execution settings that a worker can load without credentials.
type WorkflowProvider struct {
	ProviderKey     string
	AdapterKey      string
	ModelKey        string
	ProviderModelID string
	EndpointTag     string
	Queue           string
	SupportsQuery   bool
	SupportsCancel  bool
	ExpectedMaxMS   int32
	Moderation      string
}

// WorkflowModel contains the frozen provider facts and optional price unit.
type WorkflowModel struct {
	Provider  WorkflowProvider
	PriceUnit string
}

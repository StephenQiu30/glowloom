package domain

// BudgetChangedTopic identifies the versioned event published on a committed limit change.
const BudgetChangedTopic = "glowloom.billing.budget_changed.v1"

// SettledTopic identifies the versioned event published on a committed operation settlement.
const SettledTopic = "glowloom.billing.settled.v1"

// BudgetLowTopic identifies the event emitted when available credit crosses the low-balance threshold.
const BudgetLowTopic = "glowloom.billing.budget_low.v1"

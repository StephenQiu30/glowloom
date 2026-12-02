package domain

// BudgetChangedTopic identifies the event published on a committed limit change.
const BudgetChangedTopic = "glowloom.billing.budget_changed"

// SettledTopic identifies the event published on a committed operation settlement.
const SettledTopic = "glowloom.billing.settled"

// BudgetLowTopic identifies the event emitted when available credit crosses the low-balance threshold.
const BudgetLowTopic = "glowloom.billing.budget_low"

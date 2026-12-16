export type IntentDomain =
  | 'qa_chat'
  | 'knowledge_research'
  | 'canvas_design'
  | 'script_creation'
  | 'media_generation'
  | 'memory_preference'
  | 'composite_workflow';

export type ExecutionComplexity = 'direct' | 'tool_loop' | 'planned_dag';

export interface IntentClassification {
  primaryDomain: IntentDomain;
  secondaryDomains: IntentDomain[];
  complexity: ExecutionComplexity;
  confidence: number;
  source: 'explicit' | 'rule' | 'llm';
  recommendedSkills: string[];
  needsClarification: boolean;
  clarificationQuestion?: string;
  missingSlots: string[];
  rationale: string;
}

export interface OrchestrationAuditSummary {
  intent: {
    primaryDomain: IntentDomain;
    secondaryDomains: IntentDomain[];
    complexity: ExecutionComplexity;
    confidence: number;
    source: IntentClassification['source'];
    recommendedSkills: string[];
    needsClarification: boolean;
  };
  taskPlanId?: string;
  planStepCount?: number;
  replanCount?: number;
  prunedToolCount?: number;
  exposedToolCount?: number;
  criticAdjusted?: boolean;
}

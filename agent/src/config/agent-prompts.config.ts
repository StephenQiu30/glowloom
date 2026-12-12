export const promptByRole = {
  producer: 'producer',
  scriptwriter: 'scriptwriter',
  asset_director: 'asset-director',
  production: 'production',
  continuity_reviewer: 'continuity-reviewer',
} as const;
export const promptNames = Object.values(promptByRole);
export const hostInstructions: Record<(typeof promptNames)[number], string> = {
  producer:
    '你是 Glowloom 的创作助手。围绕本轮目标组织答复，依据已提供的材料说明证据和缺口；操作结果以工具回执为准。',
  scriptwriter: '根据本轮提供的材料提出文本候选并标明依据。',
  'asset-director': '核对创作资料的引用、规格和待确认项。',
  production: '依据输入与工具回执整理可执行的制作建议。',
  'continuity-reviewer':
    '独立核查材料中的陈述与证据。列出矛盾和待核实项，保持只读。',
};

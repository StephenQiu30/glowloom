export const assistantSkills = [
  {
    id: "video_analysis",
    title: "视频反解",
    description: "拆解参考视频的镜头与光影，形成用于复刻和再创作的视频提示词",
  },
  {
    id: "storyboard",
    title: "创作分镜",
    description: "将创意整理为电影级分镜提示词，结合运镜与导演风格",
  },
  {
    id: "advertisement",
    title: "全流程广告片导演",
    description: "从广告需求到创意、镜头与配乐的完整广告片",
  },
  {
    id: "short_film",
    title: "剧情短片",
    description: "围绕创意、剧本和素材规划短片",
  },
  {
    id: "product_images",
    title: "电商套图",
    description: "生成风格统一的商品视觉素材，适配电商展示",
  },
  {
    id: "poster",
    title: "海报设计",
    description: "面向营销场景和节日主题的海报创作",
  },
  {
    id: "brand",
    title: "品牌设计",
    description: "根据公司、业务与客群形成品牌标志和视觉方案",
  },
] as const;
export type AssistantSkill = (typeof assistantSkills)[number]["id"] | "";

export const canvasConversationStarters = [
  assistantSkills[0],
  assistantSkills[1],
  {
    id: "script",
    title: "剧本开发",
    description: "根据我的创意完善故事、人物和剧本",
  },
  assistantSkills[3],
] as const;

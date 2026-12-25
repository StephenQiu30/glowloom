export const studioCategories = [
  "仿真人剧",
  "漫剧",
  "出海短剧",
  "电商短剧",
  "科普宣传短剧",
  "创作课堂",
] as const;

export type StudioCategory = (typeof studioCategories)[number];

export const studioTopics = [
  {
    category: "仿真人剧",
    title: "雾港的最后一封信",
    cover: "fog-harbor",
    premise:
      "渡轮停航前，邮递员收到一封写给十年前自己的信。寄信人的名字，出现在当天的失踪名单上。",
    opening:
      "从渡口即将落锁的三分钟写起。让邮递员在送信和赶上最后一班船之间作出选择，以信封里的船票收尾。",
  },
  {
    category: "仿真人剧",
    title: "留一张电影票",
    cover: "seaside-cinema",
    premise:
      "老影院拆除前夜，放映员发现最后一场的两张票，被一对三十年没有见面的朋友分别买走。",
    opening:
      "用两张不同年代的票根交叉开场。第一集让两个观众隔着空座相认，却对当年的失约各有说法。",
  },
  {
    category: "漫剧",
    title: "鲸背上的灯塔",
    cover: "moonlight-whale",
    premise: "一名见习守灯人必须在天亮前，带一头忘了归途的云鲸找到失踪的群岛。",
    opening:
      "用三个无对白的画格交代云海、熄灭的灯塔和逐渐消散的鲸群。让主角第一次点灯就暴露自己的位置。",
  },
  {
    category: "出海短剧",
    title: "雪线另一端",
    cover: "snow-line",
    premise:
      "封山前，一位临时向导与语言不通的失主同行。两人手中的旧照片，拼出同一座山屋。",
    opening:
      "面向跨语言观众，以手势、地图和照片推动第一集，尽量少用解释性对白。让两人在山屋门口发生第一次分歧。",
  },
  {
    category: "电商短剧",
    title: "借我一只耳机",
    cover: "cobalt-headphones",
    premise:
      "录音师要在夜班车到站前，从一段嘈杂留言里听清最后一句话。耳机成为两位陌生人合作的理由。",
    opening:
      "围绕耳机编写一支竖屏营销短剧。用车门将关的声音开场，让产品自然进入行动，只使用商品资料中能证实的卖点。",
  },
  {
    category: "科普宣传短剧",
    title: "消失的影子",
    cover: "mountain-kite",
    premise:
      "同一根风筝线，上午和傍晚投下了截然不同的影子。两个孩子用一天追查“偷走影子的人”。",
    opening:
      "围绕太阳高度与影长的关系创作科普短剧，用三次同地点的观察推进推理，并以观众可以重复的小实验结束。",
  },
] as const;

export type StudioTopic = (typeof studioTopics)[number];
export const topicPrompt = (topic: StudioTopic) =>
  [topic.title, topic.premise, topic.opening].join(" ");

export const studioExercises = [
  {
    title: "用动作写人物",
    guide:
      "为同一名角色写两个面对失物的选择。删去性格形容词，只靠他拿起、放下和归还物件的顺序，让观众读懂他的变化。",
  },
  {
    title: "把转折拍清楚",
    guide:
      "把同一个转折拆成三个镜头，依次写出人物看见什么、如何反应、作出什么选择。检查每个镜头是否提供了上一镜没有的信息。",
  },
  {
    title: "给下一集留一个问题",
    guide:
      "先用一句话写下本集解决的问题，再让结尾的动作引出下一个问题。为这个动作设计一个不依赖旁白的特写。",
  },
] as const;

export const commerceHooks = [
  {
    category: "画面吸睛",
    label: "产品自动组装",
    description: "让零件在镜头中逐个归位，最后揭晓完整商品。",
  },
  {
    category: "画面吸睛",
    label: "时间静止",
    description: "人群突然定格，主角从静止的场景中取出商品。",
  },
  {
    category: "口播留人",
    label: "避坑提示",
    description: "从用户常遇到的误区开场，用实际操作解释原因。",
  },
  {
    category: "抓耳音效",
    label: "先声夺人",
    description: "先听到有辨识度的使用声，再切到商品细节。",
  },
  {
    category: "爆款脚本",
    label: "结局倒叙",
    description: "先展示令人意外的结局，再回到使用商品之前。",
  },
];

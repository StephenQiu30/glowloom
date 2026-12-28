export interface ConversationExample {
  name: string;
  builtinName?: string;
  cover: string;
  description: string;
  prompt: string;
}

export const conversationExamples = {
  agent: [
    {
      name: "叙事短片导演分镜",
      builtinName: "director-master",
      cover: "moonlight-whale",
      description: "从故事大纲到逐镜画面、声音与节奏。",
      prompt:
        "根据我提供的故事大纲或主题，简述导演意图，再用 Markdown 表格逐镜列出镜号、时长、摄影角度、景别、画面内容、场景、声音、备注和叙事目的。缺少故事时先问我，完成方案后等我确认。",
    },
    {
      name: "系列套图生成",
      cover: "amber-perfume",
      description: "围绕同一角色或产品，制作风格一致的系列图片。",
      prompt:
        "请根据我提供的产品或参考图，设计一组风格统一的图片方案，说明共同的视觉风格及每张图的构图和提示词。先给出方案，等待我确认。",
    },
    {
      name: "爆款电商短视频题材创意",
      cover: "cobalt-headphones",
      description: "整理商品卖点，生成短视频创意与拍摄提纲。",
      prompt:
        "请根据我提供的商品与目标受众，提出三组电商短视频创意，分别给出开场钩子、主卖点和镜头结构。若信息不足，请先向我提问。",
    },
  ],
  image: [
    {
      name: "质感人像摄影",
      cover: "fog-harbor",
      description: "用港口的冷色环境光与岸边灯火，拍摄雨后的人物侧像。",
      prompt:
        "雨后的港口，一名背着旧邮包的年轻女子抬头望向岸边灯火，冷蓝色烟雾与暖橙色灯光勾勒侧脸，湿发、衣料和皮包保留细腻质感。采用电影剧照构图与浅景深。",
    },
    {
      name: "设计感产品海报",
      cover: "amber-perfume",
      description: "以海面夕照衬托琥珀色香水，表现玻璃与水面的反光。",
      prompt:
        "琥珀色玻璃香水瓶立在海边湿润的礁石上，以落日作为侧逆光，瓶身折射金色波纹，远处海岸柔焦，画面留出海报标题的空间。",
    },
    {
      name: "自然风光排版",
      cover: "alpine-road",
      description: "让蜿蜒公路引导视线，给远山和天空留出呼吸空间。",
      prompt:
        "清晨的高山公路沿着山谷延伸，金色日光刚刚落在雪峰，前景保留针叶林的深绿，将蜿蜒的公路作为引导线，上方为旅行标题预留空间。",
    },
    {
      name: "水墨角色海报",
      cover: "mountain-kite",
      description: "以红色纸鸢、衣带和水墨山峦构成一个故事瞬间。",
      prompt:
        "一位手执红色纸鸢的女子回望山间，衣带与纸鸢的尾线在风中形成对角线，背景用宣纸上的水墨和淡赭色表现层叠山峦。",
    },
    {
      name: "耳机棚拍",
      cover: "cobalt-headphones",
      description: "用暖色布景与柔和阴影凸显深蓝耳机的金属细节。",
      prompt:
        "深蓝色头戴式耳机摆放在浅杏色台面，柔和侧光表现耳垫绒面和金属拉丝质感，后方是简洁拱形背景，画面干净，主体完整。",
    },
    {
      name: "柑橘静物",
      cover: "citrus-still-life",
      description: "用切开的血橙、冰块与透明玻璃表现夏日光影。",
      prompt:
        "夏日午后，一杯加入血橙片和冰块的气泡饮放在浅色石台上，旁边是切开的柑橘和叶片。低角度侧光穿过玻璃，在台面留下有层次的折射与阴影。",
    },
  ],
  video: [
    {
      name: "海边青春短片",
      cover: "seaside-cinema",
      description: "从放映机的胶片轮切向海边观众，捕捉日落前的露天影院。",
      prompt:
        "拍一段温暖的青春短片。从缓慢转动的胶片轮特写开始，镜头移到调试放映机的青年，再顺着光束转向海边银幕。海风吹动衣角和幕布，落日在背景中逐渐变暗。",
    },
    {
      name: "气泡饮品广告",
      cover: "citrus-still-life",
      description: "用果汁飞溅、冰块入杯和气泡升腾做一组有节奏的快切。",
      prompt:
        "为鲜橙气泡饮拍摄节奏鲜明的广告短片。先特写橙子被切开时的汁液，再切冰块落杯、气泡攀上杯壁的微距镜头，最后拉远定格带露珠的整杯饮品。",
    },
    {
      name: "夜行电影短片",
      cover: "last-bus",
      description: "跟随末班车窗上的倒影，穿过雨夜中明暗交替的街道。",
      prompt:
        "镜头从雨滴划过的末班车车窗缓缓向内推，焦点由窗上的霓虹倒影移向乘客的侧脸。车辆驶过路灯，暖光短暂照亮眼睛，最后拉远看夜色里驶离的车尾。",
    },
  ],
} satisfies Record<"agent" | "image" | "video", ConversationExample[]>;

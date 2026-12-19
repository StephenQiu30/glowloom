import {isBillableTool} from './billable-tool.policy.js';
import {resolveToolEffect} from './tool-policy.service.js';

export type MediaRead = 'draft' | 'estimate' | 'status' | 'pause';

// Match explicit restrictions in the author's request before adding any reference or Skill text.
// This only narrows an existing grant. An ordinary generation still goes through Go approval.
export function mediaReadRequest(goal: string): MediaRead | undefined {
  const text = goal
    .replace(/“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`/gu, '')
    .replace(/\s+/gu, '');
  if (
    /^(?:先|请|麻烦)?(?:停一下|暂停|停止|取消)(?:生成|任务|一下)?[。！!，,]*$/u.test(
      text,
    )
  )
    return 'pause';

  const negative =
    /(?:别再?|不要再?|暂时?不|先不|不用|不需要|无需|禁止|(?:^|[，,。.!！?？；;])不)(?:直接|实际|真的)?(?:生图|出图|生成(?:任何)?(?:图片|图像|视频|成片|内容)?|做成?视频|出视频|提交生成)(?=了|[，,。.!！?？；;]|$)/gu;
  const remaining = text.replace(negative, '');
  if (
    /只(?:想|要|需)?(?:查|看|问|报|估算?)(?:个|下|一下)?(?:价|价格|费用|成本|积分)/u.test(
      text,
    )
  )
    return 'estimate';

  // Exclude verbs naming a field or prompt. Keep affirmative clauses such as
  // "不要生成视频，只生成两张图片" available to the ordinary approval path.
  const action = remaining.replace(
    /(?:刚才|上次|上一轮|之前)生成的|生成(?:进度|状态)|(?:生图|出图|生成(?:图片|视频|图像))的?提示词/gu,
    '',
  );
  if (/(?:生成|生图|出图|画一张|做成?视频|再来一版|转视频)/u.test(action))
    return;

  if (/(?:先|只想)(?:问问|了解|估算|看看)(?:价格|费用|成本|积分)/u.test(text))
    return 'estimate';
  if (
    /(?:查|看|问|查询).{0,12}(?:上[一1]单|原单|上一[个次]任务|任务状态|(?:图片|视频|生成)进度|生成状态)/u.test(
      text,
    ) ||
    /(?:任务|图片|视频|上一个|上一单).{0,14}(?:做好了吗|还没好|完成了吗|进度如何|状态如何|到哪了)/u.test(
      text,
    ) ||
    /(?:刚才|上次|上一轮).{0,12}(?:图|视频|结果).{0,6}(?:没出现|没显示|没收到|不见了)/u.test(
      text,
    )
  )
    return 'status';
  if (
    remaining !== text ||
    /只(?:想|需|要|帮我)?(?:写|改|优化|讨论|设计).{0,20}(?:提示词|分镜方案|构图方案|创作思路)/u.test(
      text,
    ) ||
    /(?:解释|比较|对比|说明).{0,24}(?:文生图|图生图|图生视频|文生视频).{0,20}(?:区别|差异|原理)/u.test(
      text,
    )
  )
    return 'draft';
}

export function forMediaRead(tools: Record<string, unknown>, mode: MediaRead) {
  if (mode === 'pause') return {};
  return Object.fromEntries(
    Object.entries(tools).filter(([name, tool]) => {
      const key = name.replace(/^glowloom_/, '');
      if (resolveToolEffect(tool) !== 'read' || isBillableTool(key))
        return false;
      if (mode === 'status') return key === 'operation_task';
      if (mode === 'estimate') return key === 'catalog_models';
      return !/^operation_(?:batch_)?(?:quote|propose|confirm)$/.test(key);
    }),
  );
}

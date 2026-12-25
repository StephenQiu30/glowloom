import { useState } from "react";
import { PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const genres = {
  热门梗:
    "时间循环 规则怪谈 无限流 密室逃生 末日求生 荒野求生 追捕凶手 旧案重查 连环案件 身份谜局 失忆 记忆篡改 灵魂互换 平行世界 预知未来 AI觉醒 NPC觉醒 全民游戏 异能觉醒 隐藏身份 错认身份 信息差 反套路 死亡倒计时 封闭空间 全员恶人",
  故事背景:
    "悬疑 刑侦 犯罪 灵异 恐怖 末世 科幻 奇幻 灾难 冒险 都市 家庭 校园 历史 游戏",
  人设标签:
    "普通人 学生 办公室职员 医生 警察 侦探 记者 律师 教师 科学家 初创公司创始人 名人",
  核心关系:
    "家人 夫妻 恋人 朋友 搭档 师徒 同事 上司与下属 宿敌 竞争对手 队友 陌生人 邻居",
  观感偏好:
    "烧脑 情节反转 悬疑 紧张感 刺激 惊悚 恐怖 诡异 怪诞 智斗 生存 揭秘 压迫与恐惧 疗愈",
  受众偏好: "男频 女频 面向大众",
};
const all = Array.from(new Set(Object.values(genres).join(" ").split(" ")));

export function StudioGenre({
  id,
  selected,
  onSelect,
  custom,
  onCustom,
  disabled,
}: {
  id: string;
  selected: string[];
  onSelect: (tags: string[]) => void;
  custom: string;
  onCustom: (value: string) => void;
  disabled: boolean;
}) {
  const [category, setCategory] = useState("热门梗");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const options = query
    ? all.filter((tag) => tag.toLowerCase().includes(query))
    : genres[category as keyof typeof genres].split(" ");
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          size="sm"
          data-size="toolbar"
          variant="ghost"
          disabled={disabled}
        >
          <PenLine data-icon="inline-start" aria-hidden="true" />
          题材
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="选取故事题材"
        align="start"
        className="max-h-(--radix-popover-content-available-height) w-[min(30rem,calc(100vw-2rem))] overflow-y-auto"
      >
        <FieldGroup className="gap-3">
          <Field>
            <FieldLabel htmlFor={id + "-search"}>选取故事题材</FieldLabel>
            <Input
              id={id + "-search"}
              type="search"
              maxLength={200}
              placeholder="搜寻题材"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </Field>
          {!query && (
            <ToggleGroup
              type="single"
              size="sm"
              spacing={1}
              className="flex-wrap"
              aria-label="题材分类"
              value={category}
              onValueChange={(value) => {
                if (value) setCategory(value);
              }}
            >
              {Object.keys(genres).map((name) => (
                <ToggleGroupItem key={name} value={name}>
                  {name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {options.length ? (
            <ToggleGroup
              type="multiple"
              size="sm"
              variant="outline"
              className="flex-wrap"
              aria-label={query ? "搜索结果" : category}
              value={selected}
              onValueChange={onSelect}
            >
              {options.map((tag) => (
                <ToggleGroupItem key={tag} value={tag}>
                  {tag}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          ) : (
            <Button
              variant="secondary"
              onClick={() => {
                onCustom(search.trim());
                setSearch("");
              }}
            >
              使用自定义题材
            </Button>
          )}
          <Field>
            <FieldLabel htmlFor={id}>题材或主题</FieldLabel>
            <Input
              id={id}
              maxLength={200}
              value={custom}
              onChange={(event) => onCustom(event.target.value)}
            />
          </Field>
        </FieldGroup>
      </PopoverContent>
    </Popover>
  );
}

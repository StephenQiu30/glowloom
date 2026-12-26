import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Translation } from "./studio-input";
export const languageNames: Record<string, string> = {
  zh: "中文",
  en: "英语",
  ja: "日语",
  ko: "韩语",
  de: "德语",
  fr: "法语",
  "pt-BR": "巴西葡萄牙语",
  th: "泰语",
  id: "印度尼西亚语",
  vi: "越南语",
  ms: "马来语",
  fil: "菲律宾语",
  it: "意大利语",
  ru: "俄语",
  nl: "荷兰语",
  pl: "波兰语",
  tr: "土耳其语",
  sv: "瑞典语",
  "es-ES": "西班牙西班牙语",
  "es-MX": "墨西哥西班牙语",
  ar: "阿拉伯语",
  "pt-PT": "葡萄牙葡萄牙语",
  fi: "芬兰语",
  da: "丹麦语",
  no: "挪威语",
  cs: "捷克语",
  hu: "匈牙利语",
  el: "希腊语",
  ro: "罗马尼亚语",
  hi: "印地语",
};
export function TranslationFields({
  value,
  onChange,
  disabled,
}: {
  value: Translation;
  onChange: (next: Translation) => void;
  disabled: boolean;
}) {
  return (
    <FieldGroup className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel>原片语言</FieldLabel>
        <ToggleGroup
          type="single"
          value={value.source}
          aria-label="原片语言"
          disabled={disabled}
          onValueChange={(source) => {
            if (source)
              onChange({
                source,
                target: source === value.target ? value.source : value.target,
              });
          }}
        >
          {["zh", "en"].map((code) => (
            <ToggleGroupItem key={code} value={code}>
              {languageNames[code]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </Field>
      <Field>
        <FieldLabel htmlFor="translation-target">目标语言</FieldLabel>
        <OptionSelect
          id="translation-target"
          disabled={disabled}
          value={value.target}
          onValueChange={(target) => onChange({ ...value, target })}
          options={Object.entries(languageNames)
            .filter(([lang]) => lang !== value.source)
            .map(([value, label]) => ({ value, label }))}
        />
      </Field>
    </FieldGroup>
  );
}

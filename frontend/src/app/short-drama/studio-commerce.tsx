import { Typeset } from "@/components/ui/typeset";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import { StudioReferences } from "./studio-references";
import { Plus, X } from "lucide-react";
import {
  PersonalMediaPreview,
  type PersonalReferenceItem,
  type ReferenceOwner,
} from "@/components/media/personal-reference-picker";
import { Button } from "@/components/ui/button";

export const commerceSlots = [
  { label: "复刻视频", kind: "video" },
  { label: "商品", kind: "image" },
  { label: "角色", kind: "image" },
] as const;
type Slot = (typeof commerceSlots)[number];
export type CommerceMedia = Partial<
  Record<Slot["label"], PersonalReferenceItem>
>;

export function CommerceSources({
  owner,
  value,
  onChange,
  disabled,
  onAuthenticate,
}: {
  owner?: ReferenceOwner;
  value: CommerceMedia;
  onChange: (value: CommerceMedia) => void;
  disabled: boolean;
  onAuthenticate?: () => void;
}) {
  return (
    <div
      className="grid grid-cols-3 items-center gap-2 rounded-2xl bg-muted/50 p-4 @2xl:min-h-46"
      role="group"
      aria-label="电商短剧参考素材"
    >
      {commerceSlots.map((slot) => {
        const item = value[slot.label];
        return (
          <div key={slot.label} className="relative min-w-0">
            <StudioReferences
              compact
              owner={owner}
              disabled={disabled}
              onAuthenticate={onAuthenticate}
              value={[]}
              onChange={([selected]) => {
                if (selected) onChange({ ...value, [slot.label]: selected });
              }}
              slot={{
                kind: slot.kind,
                trigger: (
                  <Button
                    variant="ghost"
                    disabled={disabled}
                    aria-label={`选择${slot.label}`}
                    className="relative aspect-square h-auto w-full min-w-0 flex-col gap-1 rounded-xl bg-muted px-1"
                  >
                    {item ? (
                      <span className="relative size-10 overflow-hidden rounded-md">
                        <PersonalMediaPreview
                          itemID={item.id}
                          assetID={item.asset_id}
                          kind={item.kind}
                          title={item.title}
                        />
                      </span>
                    ) : (
                      <Plus aria-hidden="true" />
                    )}
                    <span
                      className={
                        item
                          ? "max-w-full truncate"
                          : "absolute top-2 left-2 text-xs"
                      }
                    >
                      {item?.title || slot.label}
                    </span>
                  </Button>
                ),
              }}
            />
            {item && (
              <Button
                size="icon-sm"
                variant="secondary"
                disabled={disabled}
                className="absolute top-0 right-0"
                aria-label={`移除${slot.label}`}
                onClick={() => {
                  const next = { ...value };
                  delete next[slot.label];
                  onChange(next);
                }}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

const templates = [
  [
    "都市奇遇｜充电宝",
    "video-remake",
    "下班前手机只剩一格电，同事翻遍背包找充电线。主角递出自带线充电宝，反转揭晓他才是每天借线的人。",
  ],
  [
    "末班车｜降噪耳机",
    "digital-human",
    "末班车快开了，录音师戴上耳机，从嘈杂留言里听清最后一句话，赶在关门前叫住失主。",
  ],
  [
    "山间客栈｜保温杯",
    "image-outpaint",
    "雪夜客栈，旅客以为炉火早已熄灭，掌柜却从清晨装好的保温杯里倒出热茶。用蒸汽特写收尾。",
  ],
  [
    "摄影棚｜补光灯",
    "image-relight",
    "摄影师试遍不同机位，模特眼神始终黯淡。助理打开口袋补光灯，固定机位对比前后光线。",
  ],
  [
    "重逢｜随身相机",
    "image-generation",
    "旧友重逢时翻出一张褪色合影，拿起随身相机复刻同一构图，用快门声衔接两个年代。",
  ],
  [
    "剧场后台｜收纳盒",
    "layer-separation",
    "开演前一分钟，演员找不到耳饰。道具师打开分层收纳盒，一镜到底展示分类取用过程。",
  ],
] as const;

export function CommerceTemplates({
  onUse,
  disabled,
}: {
  onUse: (prompt: string) => void;
  disabled: boolean;
}) {
  return (
    <section aria-label="模板">
      <Typeset as="h2" variant="section" className="mb-4 px-3">
        模板
      </Typeset>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {templates.map(([title, image, prompt]) => {
          const cover = (
            <span
              aria-hidden="true"
              className="block aspect-[3/4] w-full rounded-xl bg-cover bg-center"
              style={{
                backgroundImage: "url(/design/tools/" + image + ".webp)",
              }}
            />
          );
          return (
            <Dialog key={title}>
              <div className="relative min-w-0">
                <DialogTrigger asChild>
                  <Button
                    variant="ghost"
                    className="h-auto w-full flex-col items-start p-0"
                  >
                    {cover}
                    <Typeset
                      as="span"
                      className="w-full truncate text-left text-xs"
                    >
                      {title}
                    </Typeset>
                  </Button>
                </DialogTrigger>
                <Button
                  size="sm"
                  className="absolute right-2 bottom-8"
                  disabled={disabled}
                  aria-label={"使用" + title}
                  onClick={() => onUse(prompt)}
                >
                  使用
                </Button>
              </div>
              <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                  <DialogTitle>{title}</DialogTitle>
                  <DialogDescription>{prompt}</DialogDescription>
                </DialogHeader>
                {cover}
                <DialogFooter>
                  <DialogClose asChild>
                    <Button disabled={disabled} onClick={() => onUse(prompt)}>
                      使用模板
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          );
        })}
      </div>
    </section>
  );
}

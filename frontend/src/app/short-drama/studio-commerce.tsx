import { useState } from "react";
import { Clapperboard, Package, UserRound, X } from "lucide-react";
import {
  PersonalLibraryPicker,
  PersonalMediaPreview,
  type PersonalReferenceItem,
  type ReferenceOwner,
} from "@/components/media/personal-reference-picker";
import { Button } from "@/components/ui/button";

export const commerceSlots = [
  { label: "复刻视频", kind: "video", icon: Clapperboard },
  { label: "商品", kind: "image", icon: Package },
  { label: "角色", kind: "image", icon: UserRound },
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
  const [picking, setPicking] = useState<Slot>();
  return (
    <div
      className="grid grid-cols-3 gap-2"
      role="group"
      aria-label="电商短剧参考素材"
    >
      {commerceSlots.map((slot) => {
        const item = value[slot.label];
        return (
          <div key={slot.label} className="relative min-w-0">
            <Button
              variant="ghost"
              disabled={disabled}
              aria-label={`选择${slot.label}`}
              className="h-auto min-h-24 w-full min-w-0 flex-col gap-2 rounded-xl border border-dashed px-1"
              onClick={() => (owner ? setPicking(slot) : onAuthenticate?.())}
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
                <slot.icon aria-hidden="true" />
              )}
              <span className="max-w-full truncate">
                {item?.title || slot.label}
              </span>
            </Button>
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
      {picking && owner && (
        <PersonalLibraryPicker
          owner={owner}
          allowedKinds={[picking.kind]}
          maxSelection={1}
          onClose={() => setPicking(undefined)}
          onSelect={([item]) => {
            if (item) onChange({ ...value, [picking.label]: item });
          }}
        />
      )}
    </div>
  );
}

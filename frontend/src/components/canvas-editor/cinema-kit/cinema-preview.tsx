import Image from "next/image";
import assets from "./preview-assets.json";
import {
  cinemaCatalog,
  type CinemaKit,
  type CinemaKind,
} from "./cinema-kit-model.ts";

type PreviewAsset = { image: string };
const previews: Record<string, PreviewAsset> = assets;

export function cinemaPreviewAsset(kind: string, name: string) {
  return previews[kind + ":" + name];
}

/** Decorative previews stay separate from the persisted cinema choices. */
export function CinemaToolMark({
  kind,
  kit,
}: {
  kind: CinemaKind;
  kit?: CinemaKit;
}) {
  const asset =
    kind === "camera"
      ? (cinemaPreviewAsset("lens", kit?.camera?.lens ?? "自动") ??
        cinemaPreviewAsset("lens", "自动"))
      : kind === "motion" || kind === "style"
        ? cinemaPreviewAsset(
            kind,
            kit?.[kind] ??
              (kind === "motion"
                ? cinemaCatalog.motions[0]
                : cinemaCatalog.styles[0]),
          )
        : undefined;
  return (
    <span className="cinema-tool-mark" data-kind={kind} aria-hidden="true">
      {asset ? (
        <Image unoptimized src={asset.image} width={28} height={28} alt="" />
      ) : (
        kit?.palette?.colors.map((color, i) => (
          <i key={i} style={{ backgroundColor: color }} />
        ))
      )}
    </span>
  );
}

export function CinemaPreview({
  kind = "style",
  name = "复古对称美学",
  colors,
  eager = false,
}: {
  kind?: "camera" | "palette" | "style" | "motion";
  name?: string;
  colors?: string[];
  eager?: boolean;
}) {
  const asset =
    cinemaPreviewAsset(kind, name) ??
    (kind === "camera" ? previews["camera:自动"] : undefined);
  if (!asset)
    return (
      <span
        className="cinema-preview cinema-preview-colors"
        aria-label={name}
        role="img"
      >
        {colors?.map((color, index) => (
          <i key={index} style={{ backgroundColor: color }} />
        ))}
      </span>
    );
  return (
    <div className="cinema-preview">
      <Image
        unoptimized
        loading={eager ? "eager" : "lazy"}
        src={asset.image}
        alt={name}
        width={640}
        height={360}
        sizes={
          kind === "palette" || kind === "motion"
            ? "(max-width: 640px) 45vw, 11rem"
            : "(max-width: 640px) 85vw, 36rem"
        }
      />
    </div>
  );
}

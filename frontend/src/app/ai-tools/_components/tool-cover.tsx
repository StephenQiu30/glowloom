import Image from "next/image";

type ToolCoverSpec = {
  image: string;
  secondaryImage?: string;
  kind:
    | "split"
    | "superres"
    | "markup"
    | "filmstrip"
    | "prompt"
    | "inpaint"
    | "eraser"
    | "cutout"
    | "outpaint"
    | "layers"
    | "camera"
    | "relight"
    | "panorama"
    | "director"
    | "depth"
    | "plugin"
    | "clean";
  tag?: string;
};

const COVERS: Record<string, ToolCoverSpec> = {
  "smart-edit": {
    image: "/design/reference/studios/marketing-center.png",
    kind: "markup",
  },
  "super-resolution": {
    image: "/design/reference/covers/moonlight-whale.webp",
    kind: "superres",
  },
  "prompt-reverse": {
    image: "/design/reference/covers/moonlight-whale.webp",
    kind: "prompt",
  },
  "video-generation": {
    image: "/cinema/14cb8f8a1b3390b2.jpg",
    kind: "clean",
    tag: "HD",
  },
  "video-edit": {
    image: "/cinema/14cb8f8a1b3390b2.jpg",
    kind: "markup",
  },
  "digital-human": {
    image: "/design/perfume-77c55e0b.png",
    kind: "clean",
    tag: "SYNC",
  },
  "video-extension": {
    image: "/design/reference/covers/alpine-road.webp",
    secondaryImage: "/design/reference/covers/amber-perfume.webp",
    kind: "split",
  },
  "video-remake": {
    image: "/design/reference/covers/amber-perfume.webp",
    secondaryImage: "/design/perfume-77c55e0b.png",
    kind: "split",
  },
  "video-partial-reshoot": {
    image: "/design/reference/covers/alpine-road.webp",
    kind: "filmstrip",
  },
  "image-generation": {
    image: "/design/reference/covers/cobalt-headphones.webp",
    kind: "clean",
  },
  "image-edit": {
    image: "/design/reference/covers/citrus-still-life.webp",
    kind: "markup",
  },
  "image-inpaint": {
    image: "/design/butterfly-a86a055c.jpeg",
    kind: "inpaint",
  },
  "background-removal": {
    image: "/design/reference/covers/citrus-still-life.webp",
    kind: "cutout",
  },
  "image-eraser": {
    image: "/design/reference/covers/amber-perfume.webp",
    kind: "eraser",
  },
  "image-outpaint": {
    image: "/design/reference/covers/alpine-road.webp",
    kind: "outpaint",
  },
  "layer-separation": {
    image: "/design/reference/covers/moonlight-whale.webp",
    kind: "layers",
  },
  "image-view-control": {
    image: "/design/reference/covers/cobalt-headphones.webp",
    kind: "camera",
  },
  "image-relight": {
    image: "/design/reference/studios/marketing-left.png",
    secondaryImage: "/design/reference/covers/cobalt-headphones.webp",
    kind: "relight",
  },
  "image-panorama": {
    image: "/design/reference/covers/alpine-road.webp",
    kind: "panorama",
  },
  "3d-director": {
    image: "/cinema/40c1e8053a328131.jpg",
    kind: "director",
  },
  "motion-depth-capture": {
    image: "/cinema/40c1e8053a328131.jpg",
    kind: "depth",
  },
  "3d-render-plugin": {
    image: "/design/reference/studios/marketing-left.png",
    kind: "plugin",
  },
};

export function ToolCover({ toolId }: { toolId: string }) {
  const spec = COVERS[toolId] ?? {
    image: "/design/reference/covers/cobalt-headphones.webp",
    kind: "clean" as const,
  };

  if (spec.kind === "plugin") {
    return (
      <div className="tool-cover-stage tool-cover-plugin" aria-hidden="true">
        <div className="tool-cover-plugin-dock">
          <span className="tool-cover-plugin-tile">BL</span>
          <span className="tool-cover-plugin-tile is-featured">3D</span>
          <span className="tool-cover-plugin-tile">MA</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="tool-cover-stage"
      data-tool-cover-kind={spec.kind}
      aria-hidden="true"
    >
      <Image
        src={spec.image}
        alt=""
        fill
        unoptimized
        sizes="(max-width: 810px) 50vw, 25vw"
        className="tool-cover-image"
      />

      {spec.kind === "split" ||
      spec.kind === "superres" ||
      spec.kind === "relight" ? (
        <>
          <div className="tool-cover-split-right">
            <Image
              src={spec.secondaryImage ?? spec.image}
              alt=""
              fill
              unoptimized
              sizes="(max-width: 810px) 50vw, 25vw"
              className="tool-cover-image tool-cover-image-enhanced"
            />
          </div>
          <div className="tool-cover-split-divider">
            <span className="tool-cover-split-handle" />
          </div>
        </>
      ) : null}

      {spec.kind === "markup" ? (
        <div className="tool-cover-overlay">
          <div className="tool-cover-box is-primary">
            <span className="tool-cover-pin">1</span>
          </div>
          <div className="tool-cover-box is-secondary">
            <span className="tool-cover-pin">2</span>
          </div>
        </div>
      ) : null}

      {spec.kind === "filmstrip" ? (
        <div className="tool-cover-filmstrip">
          <span className="tool-cover-timecode">00:04</span>
          <div className="tool-cover-frames">
            <span />
            <span className="is-active" />
            <span />
          </div>
        </div>
      ) : null}

      {spec.kind === "prompt" ? (
        <div className="tool-cover-prompt-pane">
          <span className="tool-cover-prompt-glyph">T</span>
          <span className="tool-cover-prompt-line is-long" />
          <span className="tool-cover-prompt-line is-medium" />
          <span className="tool-cover-prompt-line is-short" />
        </div>
      ) : null}

      {spec.kind === "cutout" ? <div className="tool-cover-cutout" /> : null}
      {spec.kind === "inpaint" ? (
        <div className="tool-cover-inpaint-ring" />
      ) : null}
      {spec.kind === "eraser" ? (
        <div className="tool-cover-eraser-stroke" />
      ) : null}
      {spec.kind === "outpaint" ? (
        <div className="tool-cover-outpaint-frame" />
      ) : null}
      {spec.kind === "layers" ? (
        <div className="tool-cover-layers">
          <span />
          <span />
          <span />
        </div>
      ) : null}
      {spec.kind === "camera" || spec.kind === "panorama" ? (
        <div className="tool-cover-reticle">
          <span>{spec.kind === "panorama" ? "720°" : "3D CAM"}</span>
        </div>
      ) : null}
      {spec.kind === "director" ? (
        <div className="tool-cover-director-grid">
          <span>XYZ</span>
        </div>
      ) : null}
      {spec.kind === "depth" ? <div className="tool-cover-depth-scan" /> : null}
      {spec.tag ? <span className="tool-cover-tag">{spec.tag}</span> : null}
    </div>
  );
}

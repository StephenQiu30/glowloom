"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  ImageIcon,
  ImageOffIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "cn";
import { canPreload, safeHref } from "../utils/href";
import { clamp } from "../utils/range";
import { field, ghostButton, mono } from "./surfaces";

export interface GalleryImage {
  id: string;
  src: string;
  alt: string;
  caption?: string | undefined;
  source?: { label?: string | undefined; url?: string | undefined } | undefined;
}

export interface ImageGalleryProps extends Omit<
  ComponentProps<"div">,
  "children"
> {
  images: readonly GalleryImage[];
  renderItem?: (image: GalleryImage, trigger: ReactNode) => ReactNode;
  maxVisible?: number | undefined;
  onOpen?: ((id: string) => void) | undefined;
  /**
   * Origins whose thumbnails load as the gallery renders. A thumbnail from
   * any other origin shows a placeholder, and its image loads once the user
   * opens it. Same-page paths, `data:image/` and `blob:` URLs always load.
   */
  imageOrigins?: readonly string[] | undefined;
}

const keyForImage = (image: GalleryImage) => `${image.id}\u0000${image.src}`;

export function ImageGallery({
  images,
  renderItem,
  maxVisible = 6,
  onOpen,
  imageOrigins,
  className,
  ...props
}: ImageGalleryProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const previousRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const index = images.findIndex((image) => image.id === activeId);
  if (activeId !== null && index === -1) setActiveId(null);
  const activeImage = index === -1 ? undefined : images[index];
  const sourceHref = safeHref(activeImage?.source?.url);
  const visibleCount = Math.floor(clamp(maxVisible, 1, images.length));
  const visibleImages = images.slice(0, visibleCount);

  const close = useCallback(() => {
    setActiveId(null);
    triggerRef.current?.focus();
  }, []);

  const focusDialog = useCallback((node: HTMLDivElement | null) => {
    node?.closest<HTMLElement>('[role="dialog"]')?.focus();
  }, []);

  const show = useCallback(
    (nextIndex: number) => {
      const image = images[nextIndex];
      if (!image) return;
      const focused = document.activeElement;
      if (nextIndex === 0 && focused === previousRef.current) {
        nextRef.current?.focus();
      } else if (
        nextIndex === images.length - 1 &&
        focused === nextRef.current
      ) {
        previousRef.current?.focus();
      }
      setActiveId(image.id);
    },
    [images],
  );

  useEffect(() => {
    if (activeImage === undefined) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft" && index > 0) {
        event.preventDefault();
        show(index - 1);
      } else if (event.key === "ArrowRight" && index < images.length - 1) {
        event.preventDefault();
        show(index + 1);
      }
    };
    // The dialog stops keydown propagation, so only a capture listener sees the arrows.
    document.addEventListener("keydown", onKeyDown, true);

    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [activeImage, images.length, index, show]);

  const open = (nextIndex: number, trigger: HTMLButtonElement) => {
    const image = images[nextIndex];
    if (!image) return;
    triggerRef.current = trigger;
    setActiveId(image.id);
    onOpen?.(image.id);
  };

  const markFailed = (image: GalleryImage) => {
    const key = keyForImage(image);
    setFailedImages((current) =>
      current.has(key) ? current : new Set(current).add(key),
    );
  };

  if (images.length === 0) return null;

  return (
    <div
      data-slot="image-gallery"
      className={cn("@container w-full max-w-md", className)}
      {...props}
    >
      <div className="grid grid-cols-2 gap-2 @sm:grid-cols-3">
        {visibleImages.map((image, imageIndex) => {
          const failed = failedImages.has(keyForImage(image));
          const overflow =
            imageIndex === visibleCount - 1 && images.length > visibleCount;

          const trigger = (
            <button
              key={image.id}
              type="button"
              aria-label={`查看大图 · ${image.alt}`}
              onClick={(event) => open(imageIndex, event.currentTarget)}
              className={cn(
                field,
                "relative aspect-square w-full overflow-hidden rounded-xl transition-[scale,background-color] duration-150 outline-none focus-visible:ring-1 focus-visible:ring-foreground/30 motion-safe:hover:scale-[1.01] motion-safe:active:scale-[0.98] motion-reduce:transition-none",
              )}
            >
              {failed ? (
                <span className="flex size-full items-center justify-center text-muted-foreground">
                  <ImageOffIcon aria-hidden className="size-6" />
                </span>
              ) : !canPreload(image.src, imageOrigins) ? (
                <span
                  data-slot="image-gallery-placeholder"
                  className="flex size-full items-center justify-center text-muted-foreground"
                >
                  <ImageIcon aria-hidden className="size-6" />
                </span>
              ) : (
                // A picture wrapper marks a deliberate native img for the Next.js lint, because
                // next/image needs per-host config for runtime URLs and only exists in Next.js.
                <picture className="contents">
                  <img
                    src={image.src}
                    alt={image.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="size-full object-cover"
                    onError={() => markFailed(image)}
                  />
                </picture>
              )}
              {overflow ? (
                <Typeset
                  as="span"
                  className="absolute inset-0 flex items-center justify-center bg-foreground/65 text-lg font-medium text-background"
                >
                  {`+${images.length - visibleCount}`}
                </Typeset>
              ) : null}
            </button>
          );
          return renderItem ? renderItem(image, trigger) : trigger;
        })}
      </div>
      {activeImage ? (
        <Dialog
          open
          onOpenChange={(nextOpen: boolean) => {
            if (!nextOpen) close();
          }}
        >
          <DialogContent className="gap-3 p-3 duration-150 motion-reduce:animate-none sm:max-w-[min(56rem,calc(100%-2rem))]">
            <DialogTitle className="sr-only">
              {`第 ${index + 1} 张，共 ${images.length} 张`}
            </DialogTitle>
            <div
              ref={focusDialog}
              className="flex min-h-0 items-center justify-center px-10"
            >
              {failedImages.has(keyForImage(activeImage)) ? (
                <div className="flex h-[min(75vh,32rem)] w-full items-center justify-center text-muted-foreground">
                  <ImageOffIcon aria-hidden className="size-8" />
                </div>
              ) : (
                <picture className="contents">
                  <img
                    src={activeImage.src}
                    alt={activeImage.alt}
                    referrerPolicy="no-referrer"
                    className="max-h-[75vh] max-w-full object-contain"
                    onError={() => markFailed(activeImage)}
                  />
                </picture>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <button
                ref={previousRef}
                type="button"
                aria-label="上一张"
                disabled={index === 0}
                onClick={() => show(index - 1)}
                className={cn(
                  ghostButton,
                  "size-8 shrink-0 disabled:pointer-events-none disabled:opacity-30 max-md:size-11 pointer-coarse:size-11",
                )}
              >
                <ChevronLeftIcon aria-hidden className="size-4" />
              </button>
              <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                {activeImage.caption ? (
                  <Typeset className="truncate text-foreground/75">
                    {activeImage.caption}
                  </Typeset>
                ) : null}
                {activeImage.source?.label ? (
                  sourceHref ? (
                    <a
                      href={sourceHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-w-0 items-center gap-1 truncate text-muted-foreground transition-colors hover:text-foreground/80"
                    >
                      <Typeset as="span" className="truncate">
                        {activeImage.source.label}
                      </Typeset>
                      <ExternalLinkIcon
                        aria-hidden
                        className="size-3 shrink-0"
                      />
                      <span className="sr-only">（在新标签页打开）</span>
                    </a>
                  ) : (
                    <Typeset
                      as="span"
                      className="truncate text-muted-foreground"
                    >
                      {activeImage.source.label}
                    </Typeset>
                  )
                ) : null}
              </div>
              <span className={cn(mono, "shrink-0 text-muted-foreground")}>
                {`${index + 1} / ${images.length}`}
              </span>
              <button
                ref={nextRef}
                type="button"
                aria-label="下一张"
                disabled={index === images.length - 1}
                onClick={() => show(index + 1)}
                className={cn(
                  ghostButton,
                  "size-8 shrink-0 disabled:pointer-events-none disabled:opacity-30 max-md:size-11 pointer-coarse:size-11",
                )}
              >
                <ChevronRightIcon aria-hidden className="size-4" />
              </button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

"use client";

import Image from "next/image";
import { useState, type ComponentProps } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Typeset } from "@/components/ui/typeset";

export function PreviewSkeleton({ inline = false }: { inline?: boolean }) {
  return (
    <>
      <Skeleton
        asChild
        className="block size-full rounded-[inherit]"
        aria-hidden
      >
        <span />
      </Skeleton>
      {!inline && (
        <Typeset as="span" className="sr-only" role="status">
          正在读取预览…
        </Typeset>
      )}
    </>
  );
}

/** Keep the frame in place until Next Image has decoded this source. */
export function PreviewImage({
  src,
  alt,
  ...props
}: Omit<ComponentProps<typeof Image>, "onLoad">) {
  const [decoded, setDecoded] = useState<typeof src>();
  return (
    <>
      {decoded !== src && <PreviewSkeleton inline />}
      <Image
        {...props}
        src={src}
        alt={alt}
        data-slot="preview-image"
        data-ready={decoded === src}
        onLoad={() => setDecoded(src)}
      />
    </>
  );
}

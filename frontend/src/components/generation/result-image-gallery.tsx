"use client";

import { useEffect, useState, type ReactNode } from "react";
import { NearViewport } from "@/components/media/near-viewport";
import {
  requireLiveProjectMediaPreview,
  retainProjectPreview,
} from "@/components/media/project-preview";
import {
  ImageGallery,
  type GalleryImage,
} from "@/components/ui/assistant-ui/elements/image-gallery";
import { Skeleton } from "@/components/ui/skeleton";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { hasDevelopmentTransport } from "@/lib/development-transport";

type Props = {
  projectID: string;
  outputs: readonly API.TaskOutput[];
  renderOutput: (output: API.TaskOutput, thumbnail: ReactNode) => ReactNode;
  fallback: ReactNode;
};

export function ResultImageGallery(props: Props) {
  return (
    <NearViewport
      className="min-h-32"
      placeholder={<Skeleton aria-hidden className="h-32 w-full" />}
    >
      <AuthorizedGallery {...props} />
    </NearViewport>
  );
}

function AuthorizedGallery({
  projectID,
  outputs,
  renderOutput,
  fallback,
}: Props) {
  const { context, current } = useRequestContextOwner();
  const [result, setResult] = useState<{
    outputs: Props["outputs"];
    images?: GalleryImage[];
  }>();
  const allowed =
    current && (context.scopeID !== null || hasDevelopmentTransport());

  useEffect(() => {
    if (!allowed || !context.isCurrent()) return;
    const leases = outputs.map((output) =>
      retainProjectPreview(context, projectID, output.media_asset_id!, {
        expected: { kind: "image", revision: output.media_asset_revision },
        allowDevelopmentURL: true,
      }),
    );
    let attached = true;
    // Do not drop a failed item or renumber its siblings. The original output list
    // handles unavailable previews, renewal and actions for each individual asset.
    async function read() {
      if (!attached || !context.isCurrent()) return;
      try {
        const grants = await Promise.all(leases.map((lease) => lease.read()));
        if (!attached || !context.isCurrent()) return;
        const images = grants.map((grant, index) => {
          requireLiveProjectMediaPreview(grant);
          const output = outputs[index]!;
          return {
            id: output.id!,
            src: grant.url,
            alt: "第 " + (output.sequence! + 1) + " 张",
          };
        });
        setResult({ outputs, images });
      } catch {
        if (attached && context.isCurrent()) setResult({ outputs });
      }
    }
    queueMicrotask(() => void read());
    return () => {
      attached = false;
      for (const lease of leases) lease.release();
    };
  }, [allowed, context, outputs, projectID]);

  if (!current) return null;
  if (!allowed) return fallback;
  if (result?.outputs !== outputs)
    return <Skeleton className="h-32 w-full" aria-label="正在读取组图" />;
  if (!result.images) return fallback;
  return (
    <ImageGallery
      images={result.images}
      imageOrigins={result.images.map((image) => image.src)}
      maxVisible={result.images.length}
      className="max-w-none"
      onErrorCapture={() => setResult({ outputs })}
      renderItem={(image, trigger) =>
        renderOutput(
          outputs.find((output) => output.id === image.id)!,
          trigger,
        )
      }
    />
  );
}

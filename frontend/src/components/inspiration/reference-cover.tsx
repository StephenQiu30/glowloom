import Image from "next/image";

/** Fixed artwork shared by the workbench, galleries and studio templates. */
export function ReferenceCover({
  image,
  loading = "eager",
}: {
  image: string;
  loading?: "eager" | "lazy";
}) {
  return (
    <Image
      src={`/design/reference/covers/${image}.webp`}
      alt=""
      fill
      unoptimized
      loading={loading}
      className="object-cover"
    />
  );
}

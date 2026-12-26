// Model mirrors may supply weights and tokenizers, never executable browser code.
export function studioModelOrigin() {
  const origin = new URL(
    process.env.NEXT_PUBLIC_STUDIO_MODEL_ORIGIN || "https://huggingface.co",
  );
  if (
    origin.protocol !== "https:" &&
    !(
      origin.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(origin.hostname)
    )
  )
    throw new Error("模型地址需要使用 HTTPS");
  return origin.origin;
}

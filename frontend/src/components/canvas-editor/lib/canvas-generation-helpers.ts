import type { NodeGenerationInput } from "./canvas-node-generation.ts";

export function getGenerationCount(count: string) {
  return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
  const resources = [
    ...new Map(
      inputs
        .flatMap((input) => (input.type === "group" ? input.children : [input]))
        .map((input) => [input.nodeId, input]),
    ).values(),
  ];
  return {
    textCount: resources.filter((input) => input.type === "text").length,
    imageCount: resources.filter((input) => input.type === "image").length,
    videoCount: resources.filter((input) => input.type === "video").length,
    audioCount: resources.filter((input) => input.type === "audio").length,
  };
}

export function isAudioFile(file: File) {
  return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}

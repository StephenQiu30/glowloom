export function layoutLine(raw: string) {
  return raw
    .trim()
    .replace(/^#{1,6}\s+/u, "")
    .replace(/^(\*\*|__|\*|_)(.+)\1$/u, "$2")
    .trim();
}

export const englishEpisode = /^EP(?:ISODE)?\.?\s*(\d+)$/iu;
export function episodeSubtitle(raw: string, sequence?: number) {
  const title = layoutLine(raw);
  const marker = englishEpisode.exec(title);
  if (marker) return Number(marker[1]) === sequence ? "" : title;
  return title.replace(
    /^(?:第\s*[零〇一二三四五六七八九十百两\d]+\s*集|EP(?:ISODE)?\.?\s*\d+)(?=$|[\s:：、.·–—-])[\s:：、.·–—-]*/iu,
    "",
  );
}

export function episodeLabel(episode: API.Episode, index: number) {
  return [
    "第 " + (episode.seq_no ?? index + 1) + " 集",
    episodeSubtitle(episode.title ?? ""),
  ]
    .filter(Boolean)
    .join(" · ");
}

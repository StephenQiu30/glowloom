import { Typeset } from "@/components/ui/typeset";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
export function mediaPriceRows({
  rates,
  modes,
}: Pick<API.PublishedMedia, "rates" | "modes">) {
  return (rates ?? []).map((rate, index, all) => ({
    ...rate,
    label: mediaRateLabel(
      rate.metric,
      all[index - 1]?.metric,
      modes?.length === 1 && modes[0] === "image_layers",
    ),
  }));
}

export function audioRateLabel(metric: string) {
  if (metric === "audio.generation") return "音频生成 · 每分钟";
  if (metric === "audio.video_dubbing") return "视频配音 · 每分钟";
  if (metric === "audio.translation") return "视频翻配 · 每分钟";
  if (metric === "audio.separation") return "音频分轨 · 每轨每分钟";
}

function mediaRateLabel(metric: string, previous?: string, onlyLayers = false) {
  if (metric === "input") return "文本输入";
  if (metric === "output") return "图像输出";
  const audio = audioRateLabel(metric);
  if (audio) return audio;
  const [kind, source, band] = metric.split(".");
  if (kind === "video")
    return `${band} · ${source === "reference" ? "含参考视频" : "无参考视频"}`;
  if (metric === "image.reference") return "计费参考图";
  const output = source === "layer" || onlyLayers ? "拆层" : "生成";
  const lower = previous?.startsWith(`image.${source}.`)
    ? previous.split(".")[2]
    : undefined;
  if (band === "0")
    return lower ? `${output} > ${lower} 像素` : `${output} · 全部尺寸`;
  return lower
    ? `${output} > ${lower} 且 ≤ ${band} 像素`
    : `${output} ≤ ${band} 像素`;
}

export function ModelUnitPrices({
  items,
  image,
  chat = false,
}: {
  items: Array<{
    metric: string;
    label: string;
    sale?: string;
    purchase?: string;
  }>;
  image: boolean;
  chat?: boolean;
}) {
  return (
    <section className="flex flex-col gap-2">
      <Typeset as="h3" className="font-medium">
        单价（元 /{" "}
        {image && !items.some((item) => item.metric === "input")
          ? "张"
          : "百万 Token"}
        ）
      </Typeset>
      <div className="overflow-hidden rounded-lg border">
        <Table
          aria-label={
            chat ? "文本模型单价" : image ? "图像模型单价" : "视频模型单价"
          }
        >
          <TableHeader>
            <TableRow>
              <TableHead>计费项</TableHead>
              <TableHead className="text-right">售价</TableHead>
              <TableHead className="text-right">采购价</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map(({ metric, label, sale, purchase }) => (
              <TableRow key={metric}>
                <TableCell className="whitespace-normal">{label}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {sale ?? "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {purchase ?? "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

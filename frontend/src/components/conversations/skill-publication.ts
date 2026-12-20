import { isVersionedSkill } from "./conversation-state";

export class MethodInputError extends Error {}

const supported = /\.(txt|md|csv|json|png|jpe?g|webp)$/i;
export const validVersion = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

function resourceKey(file: File) {
  if (
    !supported.test(file.name) ||
    /[\\/:]/.test(file.name) ||
    Array.from(file.name).some((c) => c.charCodeAt(0) < 32)
  ) {
    throw new MethodInputError("请选择文本、表格或静态图片附件。");
  }
  return (
    (/\.(png|jpe?g|webp)$/i.test(file.name) ? "assets/" : "references/") +
    file.name
  );
}

export async function methodInput(
  fields: FormData,
  files: File[],
  base?: API.SkillVersion,
) {
  const value = (key: string) => String(fields.get(key) ?? "").trim();
  const name = base?.name ?? value("name"),
    version = value("version"),
    description = value("description");
  const instructions = value("instructions");
  const tools = value("tools")
    .split(/[\s,，]+/)
    .filter(Boolean);
  if (
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) ||
    name.length > 64 ||
    !validVersion.test(version) ||
    !description ||
    !instructions
  )
    throw new MethodInputError("请核对方法标识、版本、描述和指令。");
  if (
    tools.some((tool) => !/^[a-z][a-z0-9_-]{0,79}$/.test(tool)) ||
    new Set(tools).size !== tools.length ||
    tools.length > 32
  )
    throw new MethodInputError("工具名无效或重复。");
  const body = [
    "---",
    "name: " + JSON.stringify(name),
    "description: " + JSON.stringify(description),
    ...(tools.length ? ["allowed-tools: " + JSON.stringify(tools)] : []),
    "---",
    instructions,
  ].join("\n");
  const bytes = new TextEncoder().encode(body).length;
  if (
    bytes > 262144 ||
    files.length > 256 ||
    files.some((file) => !file.size || file.size > 262144) ||
    files.reduce((total, file) => total + file.size, bytes) > 1048576
  )
    throw new MethodInputError(
      "指令与单个附件各限 256 KB，总计限 1 MB，文件不能为空。",
    );
  const resources: Record<string, string> = {};
  for (const file of files) {
    const key = resourceKey(file);
    if (Object.hasOwn(resources, key))
      throw new MethodInputError("附件不能重名。");
    const data = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let pos = 0; pos < data.length; pos += 8192)
      binary += String.fromCharCode(...data.subarray(pos, pos + 8192));
    resources[key] = btoa(binary);
  }
  return {
    name,
    description,
    version,
    body,
    resources,
    ...(base?.skill_id ? { skill_id: base.skill_id } : {}),
  };
}

export function publicationCommand(
  projectID: string,
  item: API.SkillVersion,
  audience: "marketplace" | "project" | "withdrawn",
  catalog: API.SkillVersion[],
) {
  if (
    !item.owned ||
    item.other_project ||
    !isVersionedSkill(item) ||
    !validVersion.test(item.version) ||
    item.publication === "withdrawn" ||
    (audience !== "withdrawn" && !item.enabled)
  )
    throw new MethodInputError("该版本不可操作，请重新加载。");
  const current = catalog.find(
    (x) =>
      x.owned && x.skill_id === item.skill_id && x.publication === "current",
  );
  const expected =
    audience === "withdrawn" ? undefined : current?.resource_hash;
  const body: API.SkillPublication = {
    resource_hash: item.resource_hash,
    audience,
    ...(expected ? { expected_current_hash: expected } : {}),
  };
  return {
    params: { pid: projectID, id: item.skill_id, version: item.version },
    body,
  };
}

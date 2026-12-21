import { beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({
  list: mockFn(),
  project: mockFn(),
  create: mockFn(),
  read: mockFn(),
  item: mockFn(),
}))();

jest.doMock("@/api/media", () => ({
  listMediaLibrary: api.list,
  createMediaTransfer: api.create,
  getMediaTransfer: api.read,
  getMediaLibraryItem: api.item,
}));

jest.doMock("@/api/projects", () => ({ getProject: api.project }));

jest.doMock("@/lib/request", () => ({
  getSessionGeneration: () => 1,
  getScopeGeneration: () => 1,
}));

const { createPersonalReferenceCopy, executePersonalReferenceCopy } =
  require("@/components/media/copy-personal-references") as typeof import("@/components/media/copy-personal-references");

const actor = "11111111-1111-4111-8111-111111111111",
  project = "22222222-2222-4222-8222-222222222222",
  item = "33333333-3333-4333-8333-333333333333",
  asset = "44444444-4444-4444-8444-444444444444",
  targetItem = "55555555-5555-4555-8555-555555555555",
  jobID = "66666666-6666-4666-8666-666666666666";
beforeEach(() => {
  resetTestMocks();
  api.list.mockImplementation(({ scope }) =>
    Promise.resolve({
      current_actor_id: actor,
      current_org_id: actor,
      scope: {
        kind: scope,
        ...(scope === "project" ? { project_id: project } : {}),
      },
      revision: 2,
    }),
  );
  api.item.mockResolvedValue({
    id: item,
    revision: 3,
    asset_id: item,
    catalog_state: "active",
    media: { id: item, kind: "video", revision: 1 },
  });
  api.project.mockResolvedValue({ id: project, revision: 4 });
});
it("复制回执丢失后复用冻结输入和幂等键，不把个人素材ID传成项目素材", async () => {
  const controller = new AbortController();
  const command = await createPersonalReferenceCopy(
    project,
    [{ id: item, revision: 3, asset_id: item, asset_revision: 1 }],
    actor,
    controller.signal,
  );
  api.create
    .mockRejectedValueOnce(new Error("lost receipt"))
    .mockResolvedValueOnce({
      id: jobID,
      revision: 1,
      current_actor_id: actor,
      current_org_id: actor,
      source: { kind: "personal" },
      target: { kind: "project", project_id: project },
      status: "succeeded",
      items: [
        {
          index: 0,
          source_item_id: item,
          target_item_id: targetItem,
          target_asset_id: asset,
          status: "succeeded",
        },
      ],
    });
  api.item.mockImplementation(({ scope }) =>
    Promise.resolve(
      scope === "personal"
        ? {
            id: item,
            revision: 3,
            asset_id: item,
            catalog_state: "active",
            media: { id: item, kind: "video", revision: 1 },
          }
        : {
            id: targetItem,
            catalog_state: "active",
            asset_id: asset,
            media: {
              id: asset,
              kind: "video",
              revision: 1,
              file_name: "clip.mp4",
            },
          },
    ),
  );
  await expect(
    executePersonalReferenceCopy(command, controller.signal),
  ).rejects.toThrow("lost receipt");
  const result = await executePersonalReferenceCopy(command, controller.signal);
  expect(api.create.mock.calls[0][0]).toEqual(api.create.mock.calls[1][0]);
  expect(api.create.mock.calls[0][1].headers).toEqual(
    api.create.mock.calls[1][1].headers,
  );
  expect(result).toEqual([
    expect.objectContaining({
      id: asset,
      project_id: project,
      kind: "video",
      revision: 1,
    }),
  ]);
  expect(api.create.mock.calls[0][0].items).toEqual([
    { id: item, revision: 3 },
  ]);
});
it("异账号回执不成为可发送的项目参考", async () => {
  const signal = new AbortController().signal;
  const command = await createPersonalReferenceCopy(
    project,
    [{ id: item, revision: 3, asset_id: item, asset_revision: 1 }],
    actor,
    signal,
  );
  api.create.mockResolvedValue({
    id: jobID,
    revision: 1,
    current_actor_id: project,
    source: { kind: "personal" },
    target: { kind: "project", project_id: project },
    status: "succeeded",
    items: [],
  });
  await expect(executePersonalReferenceCopy(command, signal)).rejects.toThrow();
  expect(api.item).toHaveBeenCalledTimes(1);
});

it("素材版本在复制期间变化时保留任务而不采用新内容", async () => {
  const signal = new AbortController().signal;
  const command = await createPersonalReferenceCopy(
    project,
    [{ id: item, revision: 3, asset_id: item, asset_revision: 1 }],
    actor,
    signal,
  );
  api.create.mockResolvedValue({
    id: jobID,
    revision: 1,
    current_actor_id: actor,
    current_org_id: actor,
    source: { kind: "personal" },
    target: { kind: "project", project_id: project },
    status: "succeeded",
    items: [
      {
        index: 0,
        source_item_id: item,
        target_item_id: targetItem,
        target_asset_id: asset,
        status: "succeeded",
      },
    ],
  });
  api.item.mockResolvedValue({
    id: item,
    revision: 3,
    asset_id: item,
    catalog_state: "active",
    media: { id: item, revision: 2 },
  });
  await expect(executePersonalReferenceCopy(command, signal)).rejects.toThrow(
    "版本已变化",
  );
  expect(command.job?.id).toBe(jobID);
  expect(api.item.mock.calls.at(-1)?.[0].scope).toBe("personal");
});

it("从个人复制到团队时分别核对原件和目标的空间与组织，只采用团队副本", async () => {
  const personal = "77777777-7777-4777-8777-777777777777";
  const team = "88888888-8888-4888-8888-888888888888";
  const teamOrg = "99999999-9999-4999-8999-999999999999";
  const signal = new AbortController().signal;
  const pins = [{ id: item, revision: 3, asset_id: item, asset_revision: 1 }];
  api.list.mockImplementation(({ scope }) =>
    Promise.resolve({
      current_actor_id: actor,
      current_org_id: scope === "personal" ? actor : teamOrg,
      scope: {
        kind: scope,
        ...(scope === "project" ? { project_id: project } : {}),
      },
      revision: 2,
    }),
  );
  await expect(
    createPersonalReferenceCopy(
      project,
      pins,
      actor,
      signal,
      personal,
      personal,
    ),
  ).rejects.toThrow("身份或版本无效");
  await expect(
    createPersonalReferenceCopy(project, pins, actor, signal, personal),
  ).rejects.toThrow("身份或版本无效");
  await expect(
    createPersonalReferenceCopy(project, pins, actor, signal),
  ).rejects.toThrow("权限已变化");
  const command = await createPersonalReferenceCopy(
    project,
    pins,
    actor,
    signal,
    personal,
    team,
  );
  expect(api.item).toHaveBeenCalledWith(
    { scope: "personal", item_id: item },
    { signal, personalSourceScope: personal },
  );
  const receipt = {
    id: jobID,
    revision: 1,
    current_actor_id: actor,
    current_org_id: teamOrg,
    source_scope_id: personal,
    target_scope_id: team,
    source: { kind: "personal" },
    target: { kind: "project", project_id: project },
    status: "succeeded",
    items: [
      {
        index: 0,
        source_item_id: item,
        target_item_id: targetItem,
        target_asset_id: asset,
        status: "succeeded",
      },
    ],
  };
  api.create
    .mockResolvedValueOnce({ ...receipt, source_scope_id: team })
    .mockResolvedValueOnce({ ...receipt, target_scope_id: personal })
    .mockResolvedValueOnce(receipt);
  for (let i = 0; i < 2; i++)
    await expect(executePersonalReferenceCopy(command, signal)).rejects.toThrow(
      "回执不匹配",
    );
  api.item
    .mockResolvedValueOnce({
      id: item,
      revision: 3,
      asset_id: item,
      catalog_state: "active",
      media: { id: item, kind: "video", revision: 1 },
    })
    .mockResolvedValueOnce({
      id: targetItem,
      asset_id: asset,
      catalog_state: "active",
      media: { id: asset, kind: "video", revision: 1, file_name: "副本.mp4" },
    });
  const result = await executePersonalReferenceCopy(command, signal);
  expect(result).toEqual([
    expect.objectContaining({ id: asset, project_id: project }),
  ]);
  expect(api.item).toHaveBeenLastCalledWith(
    { scope: "project", project_id: project, item_id: targetItem },
    { signal },
  );
  expect(api.create.mock.calls[2][1]).not.toHaveProperty("personalSourceScope");
});

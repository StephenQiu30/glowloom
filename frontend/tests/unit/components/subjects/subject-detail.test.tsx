import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Subject } from "@/components/subjects/contracts";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const api = (() => ({
  remove: mockFn(),
  restore: mockFn(),
  get: mockFn(),
  versions: mockFn(),
}))();

jest.doMock("@/api/bible", () => ({
  deleteBibleEntry: api.remove,
  restoreBibleEntry: api.restore,
  getBibleEntry: api.get,
  confirmBibleEntry: mockFn(),
  listBibleVersions: api.versions,
}));

jest.doMock("@/components/subjects/subject-editor", () => ({
  SubjectEditor: () => null,
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { SubjectDetail } =
  require("@/components/subjects/subject-detail") as typeof import("@/components/subjects/subject-detail");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const id = "22222222-2222-4222-8222-222222222222",
  project = "11111111-1111-4111-8111-111111111111",
  version = "33333333-3333-4333-8333-333333333333";
const subject = {
  head: {
    id,
    project_id: project,
    kind: "character",
    revision: 1,
    current_version_id: version,
  },
  current: {
    id: version,
    entry_id: id,
    project_id: project,
    number: 1,
    character: { name: "Subject", description: "" },
  },
} as Subject;
const proof = {
  sha256: "a".repeat(64),
  revision: 2,
  current_lines: 0,
  historical_lines: 0,
  aliases: 0,
};
beforeEach(() => {
  jest.clearAllMocks();
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
});
it("已退休的空间不再确认迟到的删除影响回执", async () => {
  setCreationScope(project);
  const pending = Promise.withResolvers<never>();
  api.remove.mockReturnValueOnce(pending.promise);
  const onChanged = mockFn();
  render(
    <SubjectDetail
      subject={subject}
      onClose={mockFn()}
      onChanged={onChanged}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await act(async () => {
    setCreationScope(id);
    pending.reject(
      new RequestError("impact_acknowledgment_required", 409, {
        impact: proof,
      }),
    );
  });
  expect(api.remove).toHaveBeenCalledTimes(1);
  expect(api.remove.mock.calls[0][2].signal.aborted).toBe(true);
  expect(api.get).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("关闭详情会取消版本读取，迟到回执不再发布", async () => {
  const pending = Promise.withResolvers<API.HistoryResponse>();
  api.versions.mockReturnValueOnce(pending.promise);
  const onChanged = mockFn();
  const view = render(
    <SubjectDetail
      subject={subject}
      onClose={mockFn()}
      onChanged={onChanged}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "版本历史" }));
  expect(api.versions).toHaveBeenCalledTimes(1);
  await act(async () => {
    view.unmount();
    pending.resolve({ versions: [] });
  });
  expect(api.versions.mock.calls[0][1].signal.aborted).toBe(true);
  expect(onChanged).not.toHaveBeenCalled();
});

it("详情刷新等待期间暂停写入，关闭弹窗可以取消刷新", async () => {
  const pending = Promise.withResolvers<Subject>();
  api.get.mockReturnValueOnce(pending.promise);
  const onClose = mockFn();
  const onChanged = mockFn();
  const view = render(
    <SubjectDetail subject={subject} onClose={onClose} onChanged={onChanged} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "删除主体" })
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => {
    view.unmount();
    pending.resolve(subject);
  });
  expect(api.get.mock.calls[0][1].signal.aborted).toBe(true);
  expect(onChanged).not.toHaveBeenCalled();
});
it("uses one confirmation when the server reports zero references", async () => {
  api.remove
    .mockRejectedValueOnce(
      new RequestError("impact_acknowledgment_required", 409, {
        impact: proof,
      }),
    )
    .mockResolvedValue({
      entry_id: id,
      kind: "character",
      revision: 2,
      version_id: version,
    });
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 2, deleted: true },
  });
  const changed = mockFn();
  render(
    <SubjectDetail subject={subject} onClose={mockFn()} onChanged={changed} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  expect(api.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.remove.mock.calls[1][1]).toEqual({
    expected_revision: 1,
    acknowledged_impact: proof,
  });
});
it("unknown deletion retries the same key and cannot dismiss the pending intent", async () => {
  api.remove
    .mockRejectedValueOnce(
      new RequestError("impact_acknowledgment_required", 409, {
        impact: proof,
      }),
    )
    .mockRejectedValueOnce(new RequestError("network_error"))
    .mockResolvedValue({
      entry_id: id,
      kind: "character",
      revision: 2,
      version_id: version,
    });
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 2, deleted: true },
  });
  const changed = mockFn();
  render(
    <SubjectDetail subject={subject} onClose={mockFn()} onChanged={changed} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await screen.findByRole("button", { name: "重试原操作" });
  expect(
    screen.getByRole("button", { name: "取消" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重试原操作" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.remove.mock.calls[2]).toEqual(api.remove.mock.calls[1]);
});
it("restores the existing identity and requires the restored server state", async () => {
  api.restore.mockResolvedValue({
    entry_id: id,
    kind: "character",
    revision: 3,
    version_id: version,
  });
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 3, deleted: false },
  });
  const changed = mockFn();
  render(
    <SubjectDetail
      subject={{
        ...subject,
        head: { ...subject.head, revision: 2, deleted: true },
      }}
      onClose={mockFn()}
      onChanged={changed}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "恢复主体" }));
  fireEvent.click(screen.getByRole("button", { name: "恢复主体" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.restore.mock.calls[0][1]).toEqual({ expected_revision: 2 });
  expect(api.remove).not.toHaveBeenCalled();
});

it("blocks a stale revision until the subject is refreshed", async () => {
  api.remove.mockRejectedValue(new RequestError("revision_conflict", 409));
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 2 },
  });
  render(
    <SubjectDetail subject={subject} onClose={mockFn()} onChanged={mockFn()} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await screen.findByText("主体已在其他窗口更新，请刷新后重新确认操作。");
  expect(
    screen.getByRole("button", { name: "删除" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "刷新主体后重试" }));
  await screen.findByRole("button", { name: "编辑主体" });
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  expect(
    screen.getByRole("button", { name: "删除" }).hasAttribute("disabled"),
  ).toBe(false);
});

it("accepts a committed receipt when a later restore already advanced the head", async () => {
  api.remove
    .mockRejectedValueOnce(
      new RequestError("impact_acknowledgment_required", 409, {
        impact: proof,
      }),
    )
    .mockResolvedValue({
      entry_id: id,
      kind: "character",
      revision: 2,
      version_id: version,
    });
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 3, deleted: false },
  });
  const changed = mockFn();
  render(
    <SubjectDetail subject={subject} onClose={mockFn()} onChanged={changed} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await screen.findByText(
    "操作已完成，主体随后又有更新。当前显示的是最新状态。",
  );
  expect(changed.mock.calls[0][0].head.deleted).toBe(false);
  expect(screen.queryByRole("button", { name: "重试原操作" })).toBeNull();
});

it("asks for another confirmation only after learning that the subject is referenced", async () => {
  const referenced = { ...proof, current_lines: 2 };
  api.remove
    .mockRejectedValueOnce(
      new RequestError("impact_acknowledgment_required", 409, {
        impact: referenced,
      }),
    )
    .mockResolvedValue({
      entry_id: id,
      kind: "character",
      revision: 2,
      version_id: version,
    });
  api.get.mockResolvedValue({
    ...subject,
    head: { ...subject.head, revision: 2, deleted: true },
  });
  const changed = mockFn();
  render(
    <SubjectDetail subject={subject} onClose={mockFn()} onChanged={changed} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "删除主体" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await screen.findByText("此主体仍被引用。删除后，新创作需重新选择主体。");
  expect(api.remove).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.remove.mock.calls[1][1]).toEqual({
    expected_revision: 1,
    acknowledged_impact: referenced,
  });
});

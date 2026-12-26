import { expect, it } from "@jest/globals";
import {
  projectView,
  mountedProjectView,
} from "@/app/short-drama/project-view";

const projectID = "a72b6857-f7e9-476a-a558-3d2d42cfd27e";
const node = "eb3bc3de-6ebe-4d10-b9b0-8dd7adc326ce";
const path = "/short-drama/" + projectID;

it("remounts the active stage after a native history change, without leaking the previous editor", () => {
  expect(
    mountedProjectView(projectID, { pathname: path, search: "?tab=assets" }),
  ).toEqual(
    expect.objectContaining({
      initialTab: "assets",
      initialNode: undefined,
      initialCanvasView: false,
    }),
  );
  expect(
    mountedProjectView(projectID, {
      pathname: path,
      search: "?tab=episodes&board=" + node + "&clip=invalid",
    }),
  ).toEqual(
    expect.objectContaining({
      initialTab: "episodes",
      initialBoard: node,
      initialClip: undefined,
    }),
  );
  expect(
    mountedProjectView(projectID, {
      pathname: "/short-drama/" + node,
      search: "?tab=edit",
    }),
  ).toBeUndefined();
});

it("keeps the list explicit and rejects ambiguous stage, episode, clip and canvas ids", () => {
  expect(
    projectView({
      view: "list",
      node,
      tab: ["edit", "assets"],
      episode: [],
      clip: node,
      canvas: "x",
    }),
  ).toEqual(
    expect.objectContaining({
      initialTab: "assets",
      initialNode: undefined,
      initialEpisode: undefined,
      initialClip: undefined,
      initialCanvas: undefined,
    }),
  );
  expect(projectView({ tab: "edit", node }).initialNode).toBe(node);
  expect(projectView({ tab: "script", node }).initialNode).toBeUndefined();
});

it("restores an explicit production detail without treating a board or incidental episode as one", () => {
  const view = { tab: "episodes", episode: node, view: "episode" };
  expect(projectView(view).initialEpisodeDetail).toBe(true);
  expect(projectView({ ...view, board: projectID }).initialEpisodeDetail).toBe(
    false,
  );
  expect(projectView({ ...view, view: undefined }).initialEpisodeDetail).toBe(
    false,
  );
  expect(
    projectView({ ...view, episode: [node, node] }).initialEpisodeDetail,
  ).toBe(false);
});
it("keeps only supported, unambiguous library categories in the project URL", () => {
  const lookup = (search: string) =>
    mountedProjectView(projectID, {
      pathname: path,
      search: "?tab=assets&" + search,
    })?.initialCategory;
  expect(lookup("category=director")).toBe("director");
  expect(lookup("category=character")).toBe("character");
  expect(lookup("category=video&category=text")).toBe("all");
  expect(lookup("category=unknown")).toBe("all");
});

it("retains a personal grid view only for a specific storyboard", () => {
  const view = (search: string) =>
    mountedProjectView(projectID, { pathname: path, search })?.initialBoardGrid;
  expect(
    view("?tab=episodes&board=" + node + "&view=grid&clip=" + projectID),
  ).toBe(true);
  expect(view("?tab=episodes&view=grid")).toBe(false);
  expect(view("?tab=episodes&board=" + node + "&view=grid&view=list")).toBe(
    false,
  );
  expect(view("?tab=edit&board=" + node + "&view=grid")).toBe(false);
});

it("从制作资产库或剧本重开时单独记住剪辑工程，画布焦点与工程互不覆盖", () => {
  const timeline = crypto.randomUUID();
  const lookup = (search: string) =>
    mountedProjectView(projectID, { pathname: path, search });
  expect(
    lookup("?tab=assets&view=canvas&node=" + node + "&timeline=" + timeline),
  ).toMatchObject({
    initialNode: node,
    initialTimeline: timeline,
  });
  expect(
    lookup("?tab=assets&category=director&timeline=" + timeline),
  ).toMatchObject({
    initialCategory: "director",
    initialNode: undefined,
    initialTimeline: timeline,
  });
  expect(lookup("?tab=script&timeline=" + timeline)?.initialTimeline).toBe(
    timeline,
  );
  expect(
    lookup("?tab=episodes&timeline=not-an-id")?.initialTimeline,
  ).toBeUndefined();
  expect(
    lookup("?tab=assets&timeline=" + timeline + "&timeline=" + timeline)
      ?.initialTimeline,
  ).toBeUndefined();
  expect(
    lookup("?tab=edit&node=" + node + "&timeline=" + timeline),
  ).toMatchObject({
    initialNode: node,
    initialTimeline: undefined,
  });
});

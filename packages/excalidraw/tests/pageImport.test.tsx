import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { CaptureUpdateAction, PAGE_ID_KEY } from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { fileOpen } from "../data/filesystem";
import { serializeAsJSON } from "../data/json";
import { Excalidraw } from "../index";
import { createPage } from "../pages";

import { API } from "./helpers/api";
import { render, unmountComponent } from "./test-utils";

import type { BinaryFiles } from "../types";
import type { DrawingPage } from "../pages";

vi.mock("../data/filesystem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/filesystem")>()),
  fileOpen: vi.fn(),
}));

const { h } = window;

type PageInternals = {
  pageTree: readonly unknown[];
  createPageFolder: (pageIds: readonly string[], name: string) => void;
  undoPageManagement: () => void;
  redoPageManagement: () => void;
};
const internals = () => h.app as unknown as PageInternals;

const shape = (id: string, props = {}) =>
  API.createElement({ type: "rectangle", id, ...props });

const makePage = (
  id: string,
  name: string,
  elements: readonly ExcalidrawElement[] = [],
  background = "#ffffff",
): DrawingPage => {
  const page = createPage(id, name);
  return {
    ...page,
    elements,
    settings: { ...page.settings, viewBackgroundColor: background },
  };
};

const makeFile = (id: string, content: string) =>
  ({
    [id]: {
      id,
      mimeType: "image/png",
      dataURL: `data:image/png;base64,${content}`,
      created: 1,
    },
  } as unknown as BinaryFiles);

/** what saving a drawing with these pages writes */
const drawingFile = (pages: readonly DrawingPage[], files: BinaryFiles = {}) =>
  jsonFile(
    JSON.parse(
      serializeAsJSON(
        pages[0].elements,
        { ...h.state, pages, activePageId: pages[0].id },
        files,
        "local",
      ),
    ),
  );

const jsonFile = (content: unknown) =>
  new File([JSON.stringify(content)], "other.excalidraw", {
    type: "application/json",
  });

const importFile = async (file: Blob) => {
  let result: boolean | undefined;
  await act(async () => {
    result = await h.app.importPages(file);
  });
  return result;
};

const names = () => h.app.getPages().map((page) => page.name);
const liveElements = (page: DrawingPage) =>
  page.elements.filter((element) => !element.isDeleted);

/** the current drawing: "Page 1" (with `mine-1`) and "Notes" (open) */
const setup = async (props = {}) => {
  await render(<Excalidraw {...props} />);
  act(() => {
    h.app.syncActionResult({
      elements: [],
      appState: {
        ...h.state,
        pages: [
          makePage("p1", "Page 1", [shape("mine-1")], "#111111"),
          makePage("p2", "Notes", [shape("mine-2")], "#222222"),
        ],
        activePageId: "p2",
      },
      loadedScene: true,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  });
};

describe("importing pages from another drawing (#164)", () => {
  beforeEach(() => {
    unmountComponent();
    localStorage.clear();
  });

  it("adds every page after the existing ones and opens the first", async () => {
    await setup();

    const result = await importFile(
      drawingFile([
        makePage("x1", "Intro", [shape("a")], "#aaaaaa"),
        makePage("x2", "Outro", [shape("b"), shape("c")], "#bbbbbb"),
      ]),
    );

    expect(result).toBe(true);
    expect(names()).toEqual(["Page 1", "Notes", "Intro", "Outro"]);
    const [, , intro, outro] = h.app.getPages();
    expect(liveElements(intro)).toHaveLength(1);
    expect(liveElements(outro)).toHaveLength(2);
    expect(outro.settings.viewBackgroundColor).toBe("#bbbbbb");
    expect(h.app.getActivePageId()).toBe(intro.id);
    expect(h.state.viewBackgroundColor).toBe("#aaaaaa");
    expect(h.elements.map((element) => element.id)).toEqual(
      intro.elements.map((element) => element.id),
    );
  });

  it("leaves the existing pages exactly as they were", async () => {
    await setup();
    const before = JSON.stringify(h.app.getPages());

    await importFile(drawingFile([makePage("x1", "Intro", [shape("a")])]));

    expect(JSON.stringify(h.app.getPages().slice(0, 2))).toBe(before);
  });

  it("gives everything new ids, even for a file of this very drawing", async () => {
    await setup();
    const file = drawingFile(h.app.getPages());

    await importFile(file);
    await importFile(file);

    const pages = h.app.getPages();
    expect(pages).toHaveLength(6);
    expect(new Set(pages.map((page) => page.id)).size).toBe(6);
    const elementIds = pages.flatMap((page) =>
      page.elements.map((element) => element.id),
    );
    expect(elementIds).toHaveLength(6);
    expect(new Set(elementIds).size).toBe(6);
  });

  it("keeps elements connected to each other", async () => {
    await setup();
    const box = shape("box", {
      groupIds: ["group"],
      frameId: "frame",
      boundElements: [
        { type: "text", id: "label" },
        { type: "arrow", id: "arrow" },
      ],
    });
    const label = API.createElement({
      type: "text",
      id: "label",
      text: "hi",
      containerId: "box",
      groupIds: ["group"],
      frameId: "frame",
    });
    const arrow = API.createElement({
      type: "arrow",
      id: "arrow",
      endBinding: {
        elementId: "box",
        fixedPoint: [0.5, 0.5],
        mode: "orbit",
      } as any,
    });
    const frame = API.createElement({ type: "frame", id: "frame" });
    const masked = {
      ...shape("masked"),
      maskIds: ["box"],
    } as ExcalidrawElement;

    await importFile(
      drawingFile([
        makePage("x1", "Linked", [box, label, arrow, frame, masked]),
      ]),
    );

    const elements = h.elements as any[];
    expect(elements).toHaveLength(5);
    const byType = (type: string) => elements.find((el) => el.type === type);
    const newMasked = elements.find((el) => el.maskIds?.length);
    const newBox = elements.find(
      (el) => el.type === "rectangle" && el !== newMasked,
    );
    for (const id of ["box", "label", "arrow", "frame", "masked"]) {
      expect(elements.map((el) => el.id)).not.toContain(id);
    }
    expect(byType("text").containerId).toBe(newBox.id);
    expect(newBox.boundElements).toEqual(
      expect.arrayContaining([
        { type: "text", id: byType("text").id },
        { type: "arrow", id: byType("arrow").id },
      ]),
    );
    expect(byType("arrow").endBinding.elementId).toBe(newBox.id);
    expect(newBox.frameId).toBe(byType("frame").id);
    expect(newMasked.maskIds).toEqual([newBox.id]);
    expect(newBox.groupIds).toHaveLength(1);
    expect(newBox.groupIds).toEqual(byType("text").groupIds);
    expect(newBox.groupIds).not.toEqual(["group"]);
  });

  it("numbers names that are taken, by existing or imported pages", async () => {
    await setup();

    await importFile(
      drawingFile([
        makePage("x1", "page 1"),
        makePage("x2", "Page 1"),
        makePage("x3", "Fresh"),
        makePage("x4", "   "),
        makePage("x5", "L".repeat(80)),
      ]),
    );

    expect(names()).toEqual([
      "Page 1",
      "Notes",
      "page 1 (1)",
      "Page 1 (2)",
      "Fresh",
      "Page 2",
      "L".repeat(50),
    ]);
  });

  it("imports an older drawing without pages as one page", async () => {
    await setup();

    await importFile(
      jsonFile({
        type: "excalidraw",
        version: 2,
        elements: [shape("old-1"), shape("old-2")],
        appState: { viewBackgroundColor: "#cccccc" },
      }),
    );

    expect(names()).toEqual(["Page 1", "Notes", "Page 1 (1)"]);
    expect(h.elements).toHaveLength(2);
    expect(h.state.viewBackgroundColor).toBe("#cccccc");
  });

  it("brings images along without replacing the ones already there", async () => {
    await setup();
    act(() => h.app.addFiles(Object.values(makeFile("shared", "MINE"))));
    const image = (id: string, fileId: string) =>
      API.createElement({ type: "image", id, fileId: fileId as any });

    await importFile(
      drawingFile(
        [makePage("x1", "Images", [image("a", "shared"), image("b", "new")])],
        { ...makeFile("shared", "THEIRS"), ...makeFile("new", "NEW") },
      ),
    );

    const files = h.app.files as Record<string, { dataURL: string }>;
    expect(files.shared.dataURL).toContain("MINE");
    expect(files.new.dataURL).toContain("NEW");
    expect(h.elements.map((el: any) => el.fileId)).toEqual(["shared", "new"]);
  });

  it("keeps folders, and adds the pages below them", async () => {
    await setup();
    act(() => internals().createPageFolder(["p1", "p2"], "Mine"));

    await importFile(drawingFile([makePage("x1", "Intro")]));

    expect(internals().pageTree).toEqual([
      expect.objectContaining({
        type: "folder",
        name: "Mine",
        pageIds: ["p1", "p2"],
      }),
      { type: "page", pageId: h.app.getActivePageId() },
    ]);
  });

  it("is one step to undo and redo", async () => {
    await setup();
    await importFile(
      drawingFile([makePage("x1", "Intro", [shape("a")]), makePage("x2", "B")]),
    );

    act(() => internals().undoPageManagement());
    expect(names()).toEqual(["Page 1", "Notes"]);
    expect(h.app.getActivePageId()).toBe("p2");
    expect(h.elements.map((element) => element.id)).toEqual(["mine-2"]);

    act(() => internals().redoPageManagement());
    expect(names()).toEqual(["Page 1", "Notes", "Intro", "B"]);
    expect(h.elements).toHaveLength(1);
  });

  it("tags elements with their new page in a room", async () => {
    await setup({ isCollaborating: true });

    await importFile(
      drawingFile([
        makePage("x1", "Intro", [
          {
            ...shape("a"),
            customData: { [PAGE_ID_KEY]: "x1", kept: true },
          },
        ]),
      ]),
    );

    expect(h.elements[0].customData).toEqual({
      [PAGE_ID_KEY]: h.app.getActivePageId(),
      kept: true,
    });
  });

  it("marks images as not uploaded yet in a room", async () => {
    await setup({ isCollaborating: true });
    const image = {
      ...API.createElement({ type: "image", id: "a", fileId: "new" as any }),
      status: "saved",
    } as ExcalidrawElement;

    await importFile(
      drawingFile([makePage("x1", "Images", [image])], makeFile("new", "NEW")),
    );

    expect((h.elements[0] as any).status).toBe("pending");
  });

  it.each([
    ["not JSON", () => new File(["nope"], "a.excalidraw")],
    ["some other JSON", () => jsonFile({ hello: "world" })],
    [
      "a library",
      () => jsonFile({ type: "excalidrawlib", version: 2, libraryItems: [] }),
    ],
    [
      "a drawing with a broken page",
      () =>
        jsonFile({
          type: "excalidraw",
          elements: [],
          appState: {
            pages: [makePage("x1", "Fine", [shape("a")]), { id: "x2" }],
          },
        }),
    ],
    [
      "a page with broken elements",
      () =>
        jsonFile({
          type: "excalidraw",
          elements: [],
          appState: { pages: [{ ...makePage("x1", "Bad"), elements: [null] }] },
        }),
    ],
  ])("rejects an invalid file: %s", async (_, makeInvalidFile) => {
    await setup();
    const before = JSON.stringify(h.app.getPages());

    expect(await importFile(makeInvalidFile())).toBe(false);

    expect(h.state.errorMessage).toBe("Couldn't load invalid file");
    expect(JSON.stringify(h.app.getPages())).toBe(before);
    expect(h.app.getActivePageId()).toBe("p2");
  });

  it("explains that an image has no drawing in it", async () => {
    await setup();

    const svg = new File(["<svg></svg>"], "a.svg", { type: "image/svg+xml" });
    expect(await importFile(svg)).toBe(false);

    expect(h.state.errorMessage).toContain(
      "does not seem to contain any scene",
    );
    expect(names()).toEqual(["Page 1", "Notes"]);
  });

  it("does nothing in view mode", async () => {
    await setup();
    API.setAppState({ viewModeEnabled: true });

    const result = await importFile(drawingFile([makePage("x1", "Intro")]));

    expect(result).toBe(false);
    expect(names()).toEqual(["Page 1", "Notes"]);
  });
});

describe("the Import pages button (#164)", () => {
  beforeEach(() => {
    unmountComponent();
    localStorage.clear();
    vi.mocked(fileOpen).mockReset();
  });

  const getButton = () =>
    screen.queryByRole("button", {
      name: "Import pages",
    }) as HTMLButtonElement | null;
  const openSidebar = () =>
    fireEvent.click(screen.getByRole("button", { name: "Pages" }));

  it("imports the chosen file, shows its pages, and can be undone", async () => {
    await setup();
    openSidebar();
    vi.mocked(fileOpen).mockResolvedValue(
      drawingFile([makePage("x1", "Intro"), makePage("x2", "Outro")]) as any,
    );

    fireEvent.click(getButton()!);

    await waitFor(() =>
      expect(names()).toEqual(["Page 1", "Notes", "Intro", "Outro"]),
    );
    expect(screen.queryAllByText("Intro").length).toBeGreaterThan(0);
    expect(h.state.toast?.message).toBe("Pages imported: 2");

    const undoButtons = screen.getAllByRole("button", { name: "Undo" });
    const pageUndo = undoButtons.find((button) =>
      button.closest(".page-navigation"),
    );
    fireEvent.click(pageUndo!);
    expect(names()).toEqual(["Page 1", "Notes"]);
  });

  it("does nothing if the file picker is cancelled", async () => {
    await setup();
    openSidebar();
    vi.mocked(fileOpen).mockRejectedValue(
      Object.assign(new Error("cancelled"), { name: "AbortError" }),
    );

    await act(async () => {
      fireEvent.click(getButton()!);
    });

    expect(fileOpen).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["Page 1", "Notes"]);
    expect(h.state.errorMessage).toBeNull();
  });

  it("is disabled in view mode", async () => {
    await setup();
    openSidebar();
    expect(getButton()!.disabled).toBe(false);

    API.setAppState({ viewModeEnabled: true });

    expect(getButton()!.disabled).toBe(true);
  });

  it("is hidden if the host app disables loading files", async () => {
    await setup({ UIOptions: { canvasActions: { loadScene: false } } });
    openSidebar();

    expect(screen.queryByRole("button", { name: "Add page" })).not.toBeNull();
    expect(getButton()).toBeNull();
  });
});

import React from "react";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { strFromU8, unzipSync } from "fflate";
import { vi } from "vitest";

import { CaptureUpdateAction } from "@excalidraw/element";

import { actionSaveFileToDisk } from "../actions/actionExport";
import { loadFromBlob } from "../data/blob";
import { downloadFile, fileSave } from "../data/filesystem";
import { resaveAsImageWithScene } from "../data/resave";
import { Excalidraw } from "../index";
import { createPage } from "../pages";

import { API } from "./helpers/api";
import { render, unmountComponent } from "./test-utils";

import type { BinaryFiles } from "../types";
import type { DrawingPage } from "../pages";

vi.mock("../data/filesystem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/filesystem")>()),
  fileSave: vi.fn(async () => ({ name: "Saved.excalidraw" })),
  downloadFile: vi.fn(),
}));

const { h } = window;

const makePage = (
  id: string,
  name: string,
  background: string,
  elements: DrawingPage["elements"],
): DrawingPage => {
  const page = createPage(id, name);
  return {
    ...page,
    elements,
    settings: { ...page.settings, viewBackgroundColor: background },
  };
};

const makeFiles = (...ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => [
      id,
      {
        id,
        mimeType: "image/png",
        dataURL: `data:image/png;base64,${id}`,
        created: 1,
      },
    ]),
  ) as unknown as BinaryFiles;

/** loads pages p1, p2 (open) and p3, each with one image of its own */
const setup = async () => {
  await render(<Excalidraw name="Drawing" initialData={{ elements: [] }} />);
  const image = (n: number) =>
    API.createElement({
      type: "image",
      id: `el-${n}`,
      fileId: `file-${n}` as any,
    });
  const pages = [
    makePage("p1", "First", "#111111", [image(1)]),
    makePage("p2", "Second", "#222222", [image(2)]),
    makePage("p3", "Third: a/b", "#333333", [image(3)]),
  ];
  act(() => {
    h.app.syncActionResult({
      elements: [],
      appState: { ...h.state, pages, activePageId: "p2" },
      files: makeFiles("file-1", "file-2", "file-3"),
      loadedScene: true,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  });
};

// jsdom's Blob has no text()
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const save = async (value?: { pageIds: string[] }) => {
  act(() => {
    h.app.actionManager.executeAction(actionSaveFileToDisk, "ui", value);
  });
  return getSaved();
};

const getSaved = async () => {
  await waitFor(() => expect(h.state.toast).not.toBeNull());
  expect(fileSave).toHaveBeenCalledTimes(1);
  const [blob, options] = vi.mocked(fileSave).mock.calls[0];
  const text = await readBlob(await blob);
  return { json: JSON.parse(text), text, options };
};

const pageIdsOf = (json: any) => json.appState.pages.map((p: any) => p.id);
const elementIdsOf = (json: any) => json.elements.map((el: any) => el.id);

describe("exporting chosen pages to .excalidraw (#164)", () => {
  beforeEach(async () => {
    unmountComponent();
    localStorage.clear();
    vi.mocked(fileSave).mockClear();
    await setup();
  });

  it("exports only the open page", async () => {
    const { json, options } = await save({ pageIds: ["p2"] });

    expect(pageIdsOf(json)).toEqual(["p2"]);
    expect(elementIdsOf(json)).toEqual(["el-2"]);
    expect(Object.keys(json.files)).toEqual(["file-2"]);
    expect(json.appState.activePageId).toBe("p2");
    expect(options.name).toBe("Drawing - Second");
  });

  it("exports a page that isn't open, with its own background", async () => {
    const { json, options } = await save({ pageIds: ["p3"] });

    expect(pageIdsOf(json)).toEqual(["p3"]);
    expect(elementIdsOf(json)).toEqual(["el-3"]);
    expect(Object.keys(json.files)).toEqual(["file-3"]);
    expect(json.appState.activePageId).toBe("p3");
    expect(json.appState.viewBackgroundColor).toBe("#333333");
    expect(options.name).toBe("Drawing - Third_ a_b");
    // the editor itself stays where it was
    expect(h.app.getActivePageId()).toBe("p2");
    expect(h.state.viewBackgroundColor).toBe("#222222");
  });

  it("exports several pages in page order, whatever order they were picked in", async () => {
    const { json, options } = await save({ pageIds: ["p3", "p1"] });

    expect(pageIdsOf(json)).toEqual(["p1", "p3"]);
    expect(elementIdsOf(json)).toEqual(["el-1", "el-3"]);
    expect(json.appState.activePageId).toBe("p1");
    expect(options.name).toBe("Drawing - Pages");
  });

  it("writes a file that loads with just the exported pages", async () => {
    const { text } = await save({ pageIds: ["p1", "p3"] });
    const loaded = await loadFromBlob(new Blob([text]), null, null);

    expect(
      loaded.appState.pages?.map((page) => [
        page.name,
        page.elements.map((element) => element.id),
      ]),
    ).toEqual([
      ["First", ["el-1"]],
      ["Third: a/b", ["el-3"]],
    ]);
  });

  it("doesn't make a partial export the drawing's active file", async () => {
    const { fileHandle, name } = h.state;
    await save({ pageIds: ["p1"] });

    expect(h.state.fileHandle).toBe(fileHandle);
    expect(h.state.name).toBe(name);
  });

  it.each([
    ["no selection given", undefined],
    ["every page selected", { pageIds: ["p1", "p2", "p3"] }],
  ])("saves the whole drawing as before: %s", async (_, value) => {
    const { json, options } = await save(value);

    expect(pageIdsOf(json)).toEqual(["p1", "p2", "p3"]);
    expect(elementIdsOf(json)).toEqual(["el-1", "el-2", "el-3"]);
    expect(json.appState.activePageId).toBe("p2");
    expect(options.name).toBe("Drawing");
    expect(h.state.fileHandle?.name).toBe("Saved.excalidraw");
  });

  it.each([
    ["nothing selected", []],
    ["only an unknown page", ["gone"]],
    ["a known and an unknown page", ["p1", "gone"]],
  ])("saves nothing and shows an error: %s", async (_, pageIds) => {
    act(() => {
      h.app.actionManager.executeAction(actionSaveFileToDisk, "ui", {
        pageIds,
      });
    });

    await waitFor(() =>
      expect(h.state.errorMessage).toMatch(/select at least one page/),
    );
    expect(fileSave).not.toHaveBeenCalled();

    // a rejected export doesn't block the next one
    act(() => h.setState({ errorMessage: null }));
    const { json } = await save({ pageIds: ["p1"] });
    expect(pageIdsOf(json)).toEqual(["p1"]);
  });
});

describe("page picker in the save dialog (#164)", () => {
  beforeEach(async () => {
    unmountComponent();
    localStorage.clear();
    vi.mocked(fileSave).mockClear();
  });

  const openDialog = async () => {
    API.setAppState({ openDialog: { name: "jsonExport" } });
    return within(await screen.findByRole("dialog"));
  };
  type Dialog = Awaited<ReturnType<typeof openDialog>>;

  const pickMode = (dialog: Dialog, name: string) =>
    fireEvent.click(dialog.getByRole("radio", { name }));
  const saveButton = (dialog: Dialog) =>
    dialog.getByRole("button", { name: "Save to file" }) as HTMLButtonElement;
  const checkedPages = (dialog: Dialog) =>
    (dialog.getAllByRole("checkbox") as HTMLInputElement[])
      .filter((checkbox) => checkbox.checked)
      .map((checkbox) => checkbox.closest("label")!.textContent);

  it("saves every page by default", async () => {
    await setup();
    const dialog = await openDialog();

    fireEvent.click(saveButton(dialog));

    expect(pageIdsOf((await getSaved()).json)).toEqual(["p1", "p2", "p3"]);
  });

  it("saves only the open page", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Current page");
    fireEvent.click(saveButton(dialog));

    expect(pageIdsOf((await getSaved()).json)).toEqual(["p2"]);
    expect(h.state.openDialog).toBeNull();
  });

  it("saves the ticked pages, starting from the open one", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    expect(checkedPages(dialog)).toEqual(["2. Second"]);
    fireEvent.click(dialog.getByRole("checkbox", { name: "3. Third: a/b" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "1. First" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "2. Second" }));
    fireEvent.click(saveButton(dialog));

    expect(pageIdsOf((await getSaved()).json)).toEqual(["p1", "p3"]);
  });

  it("selects a range of pages by number", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    fireEvent.change(
      dialog.getByRole("textbox", { name: "Select pages by number" }),
      { target: { value: "2-3" } },
    );
    fireEvent.click(dialog.getByRole("button", { name: "Select" }));
    expect(checkedPages(dialog)).toEqual(["2. Second", "3. Third: a/b"]);
    fireEvent.click(saveButton(dialog));

    expect(pageIdsOf((await getSaved()).json)).toEqual(["p2", "p3"]);
  });

  it("rejects an invalid range and keeps the selection", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    fireEvent.change(
      dialog.getByRole("textbox", { name: "Select pages by number" }),
      { target: { value: "2-9" } },
    );

    expect(dialog.getByRole("alert").textContent).toContain("from 1 to 3");
    expect(
      (dialog.getByRole("button", { name: "Select" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(checkedPages(dialog)).toEqual(["2. Second"]);
  });

  it("can't save while no page is ticked", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    fireEvent.click(dialog.getByRole("checkbox", { name: "2. Second" }));
    expect(saveButton(dialog).disabled).toBe(true);

    fireEvent.click(dialog.getByRole("checkbox", { name: "1. First" }));
    expect(saveButton(dialog).disabled).toBe(false);
  });

  it("shows no picker for a single-page drawing", async () => {
    await render(<Excalidraw />);
    const dialog = await openDialog();

    expect(dialog.queryByRole("radio")).toBeNull();
    expect(saveButton(dialog).disabled).toBe(false);
  });
});

describe("page picker in the image dialog (#164)", () => {
  beforeEach(async () => {
    unmountComponent();
    localStorage.clear();
    vi.mocked(fileSave).mockClear();
    vi.mocked(fileSave).mockResolvedValue({ name: "Saved.svg" } as any);
  });

  afterEach(() => {
    vi.mocked(fileSave).mockResolvedValue({
      name: "Saved.excalidraw",
    } as any);
  });

  const openDialog = async () => {
    API.setAppState({ openDialog: { name: "imageExport" } });
    // not by role: the properties panel's color picker is a "dialog" too
    return within(
      await waitFor(() => {
        const modal = document.querySelector<HTMLElement>(".ImageExportModal");
        expect(modal).not.toBeNull();
        return modal!;
      }),
    );
  };
  type Dialog = Awaited<ReturnType<typeof openDialog>>;

  const pickMode = (dialog: Dialog, name: string) =>
    fireEvent.click(dialog.getByRole("radio", { name }));
  const exportButton = (dialog: Dialog, type: "PNG" | "SVG") =>
    dialog.getByRole("button", {
      name: `Export to ${type}`,
    }) as HTMLButtonElement;
  const tick = (dialog: Dialog, name: string) =>
    fireEvent.click(dialog.getByRole("checkbox", { name }));

  const getExported = async () => {
    await waitFor(() => expect(fileSave).toHaveBeenCalledTimes(1));
    const [blob, options] = vi.mocked(fileSave).mock.calls[0];
    return { blob: await blob, options };
  };

  /** loads the scene embedded in an exported SVG */
  const loadEmbedded = async (svg: string) =>
    loadFromBlob(new Blob([svg], { type: "image/svg+xml" }), null, null);

  it("exports the open page by default", async () => {
    await setup();
    API.setAppState({ exportEmbedScene: true });
    const dialog = await openDialog();

    fireEvent.click(exportButton(dialog, "SVG"));

    const { blob, options } = await getExported();
    const svg = await readBlob(blob);
    expect(svg).toContain('fill="#222222"');
    expect((await loadEmbedded(svg)).elements.map((el) => el.id)).toEqual([
      "el-2",
    ]);
    expect(options.name).toBe("Drawing - Second");
  });

  it("exports a page that isn't open, with its own background", async () => {
    await setup();
    API.setAppState({ exportEmbedScene: true });
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    tick(dialog, "2. Second");
    tick(dialog, "3. Third: a/b");
    fireEvent.click(exportButton(dialog, "SVG"));

    const { blob, options } = await getExported();
    const svg = await readBlob(blob);
    expect(svg).toContain('fill="#333333"');
    expect(svg).not.toContain('fill="#222222"');
    const embedded = await loadEmbedded(svg);
    expect(embedded.elements.map((el) => el.id)).toEqual(["el-3"]);
    expect(Object.keys(embedded.files)).toEqual(["file-3"]);
    expect(options.name).toBe("Drawing - Third_ a_b");
    // the editor itself stays where it was
    expect(h.app.getActivePageId()).toBe("p2");
    expect(h.state.viewBackgroundColor).toBe("#222222");
  });

  it("exports a page that isn't open to PNG", async () => {
    await setup();
    // jsdom never loads images, so the PNG needs a page without one
    act(() =>
      h.app.setPageElements(
        new Map([["p1", [API.createElement({ type: "rectangle" })]]]),
      ),
    );
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    tick(dialog, "2. Second");
    tick(dialog, "1. First");
    fireEvent.click(exportButton(dialog, "PNG"));

    const { blob, options } = await getExported();
    expect(blob.type).toBe("image/png");
    expect(options.name).toBe("Drawing - First");
    expect(options.extension).toBe("png");
  });

  it("doesn't make an image of one page the drawing's active file", async () => {
    await setup();
    API.setAppState({ exportEmbedScene: true });
    const { fileHandle } = h.state;
    const dialog = await openDialog();

    fireEvent.click(exportButton(dialog, "SVG"));

    await waitFor(() => expect(h.state.toast).not.toBeNull());
    expect(h.state.fileHandle).toBe(fileHandle);
  });

  it("offers 'only selected' just for the open page", async () => {
    await setup();
    API.setAppState({ selectedElementIds: { "el-2": true } });
    const dialog = await openDialog();
    expect(dialog.queryByText("Only selected")).not.toBeNull();

    pickMode(dialog, "Selected pages");
    tick(dialog, "2. Second");
    tick(dialog, "1. First");

    expect(dialog.queryByText("Only selected")).toBeNull();
  });

  it("can't export while no page is ticked", async () => {
    await setup();
    const dialog = await openDialog();

    pickMode(dialog, "Selected pages");
    tick(dialog, "2. Second");

    expect(exportButton(dialog, "PNG").disabled).toBe(true);
    expect(exportButton(dialog, "SVG").disabled).toBe(true);
  });

  it("keeps the name and active file behaviour of single-page drawings", async () => {
    await render(<Excalidraw name="Drawing" />);
    API.setElements([API.createElement({ type: "rectangle", id: "only" })]);
    API.setAppState({ exportEmbedScene: true });
    const dialog = await openDialog();
    expect(dialog.queryByRole("radio", { name: "Current page" })).toBeNull();

    fireEvent.click(exportButton(dialog, "SVG"));

    expect((await getExported()).options.name).toBe("Drawing");
    await waitFor(() => expect(h.state.fileHandle?.name).toBe("Saved.svg"));
  });

  describe("several pages at once", () => {
    /** replaces the pages' images, which jsdom never loads for a PNG */
    const setPageElements = (
      elementsByPage: Record<string, DrawingPage["elements"]>,
    ) =>
      act(() => h.app.setPageElements(new Map(Object.entries(elementsByPage))));
    const shape = (id: string) => API.createElement({ type: "rectangle", id });

    const getZip = async () => {
      const { blob, options } = await getExported();
      const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
      });
      return { files: unzipSync(new Uint8Array(buffer)), options };
    };

    it("exports every page to SVG in one zip", async () => {
      await setup();
      API.setAppState({ exportEmbedScene: true });
      const dialog = await openDialog();

      pickMode(dialog, "All pages");
      fireEvent.click(exportButton(dialog, "SVG"));

      const { files, options } = await getZip();
      expect(options.name).toBe("Drawing - Pages");
      expect(options.extension).toBe("zip");
      expect(Object.keys(files)).toEqual([
        "1. First.excalidraw.svg",
        "2. Second.excalidraw.svg",
        "3. Third_ a_b.excalidraw.svg",
      ]);
      const contents = await Promise.all(
        Object.values(files).map(async (file) => {
          const svg = strFromU8(file);
          const { elements } = await loadEmbedded(svg);
          return [/fill="(#\d{6})"/.exec(svg)?.[1], elements.map((e) => e.id)];
        }),
      );
      expect(contents).toEqual([
        ["#111111", ["el-1"]],
        ["#222222", ["el-2"]],
        ["#333333", ["el-3"]],
      ]);
    });

    it("exports only the ticked pages to PNG", async () => {
      await setup();
      setPageElements({ p1: [shape("a")], p3: [shape("c")] });
      const dialog = await openDialog();

      pickMode(dialog, "Selected pages");
      tick(dialog, "2. Second");
      tick(dialog, "3. Third: a/b");
      tick(dialog, "1. First");
      fireEvent.click(exportButton(dialog, "PNG"));

      const { files } = await getZip();
      expect(Object.keys(files)).toEqual(["1. First.png", "3. Third_ a_b.png"]);
    });

    it("leaves out empty pages and says so", async () => {
      await setup();
      setPageElements({ p1: [] });
      const dialog = await openDialog();

      pickMode(dialog, "All pages");
      fireEvent.click(exportButton(dialog, "SVG"));

      const { files } = await getZip();
      expect(Object.keys(files)).toEqual([
        "2. Second.svg",
        "3. Third_ a_b.svg",
      ]);
      await waitFor(() =>
        expect(h.state.toast?.message).toContain("Empty pages left out: 1"),
      );
    });

    it("saves nothing if every page is empty", async () => {
      await setup();
      setPageElements({ p1: [], p2: [], p3: [] });
      const dialog = await openDialog();

      pickMode(dialog, "All pages");
      fireEvent.click(exportButton(dialog, "SVG"));

      await waitFor(() =>
        expect(h.state.errorMessage).toBe("Cannot export empty canvas."),
      );
      expect(fileSave).not.toHaveBeenCalled();
    });

    it("exports whole pages even if something is selected", async () => {
      await setup();
      setPageElements({ p2: [shape("picked"), shape("other")] });
      API.setAppState({
        selectedElementIds: { picked: true },
        exportEmbedScene: true,
      });
      const dialog = await openDialog();

      pickMode(dialog, "All pages");
      expect(dialog.queryByText("Only selected")).toBeNull();
      fireEvent.click(exportButton(dialog, "SVG"));

      const { files } = await getZip();
      const svg = strFromU8(files["2. Second.excalidraw.svg"]);
      expect((await loadEmbedded(svg)).elements.map((e) => e.id)).toEqual([
        "picked",
        "other",
      ]);
    });

    it("downloads separate files instead of a zip", async () => {
      vi.mocked(downloadFile).mockClear();
      await setup();
      API.setAppState({ exportEmbedScene: true });
      const dialog = await openDialog();

      pickMode(dialog, "All pages");
      pickMode(dialog, "Separate files");
      fireEvent.click(exportButton(dialog, "SVG"));

      await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(3));
      const downloads = await Promise.all(
        vi.mocked(downloadFile).mock.calls.map(async ([blob, fileName]) => {
          const { elements } = await loadEmbedded(await readBlob(blob));
          return [fileName, elements.map((e) => e.id)];
        }),
      );
      expect(downloads).toEqual([
        ["Drawing - 1. First.excalidraw.svg", ["el-1"]],
        ["Drawing - 2. Second.excalidraw.svg", ["el-2"]],
        ["Drawing - 3. Third_ a_b.excalidraw.svg", ["el-3"]],
      ]);
      expect(fileSave).not.toHaveBeenCalled();
    });

    it("asks how to save only when several pages are picked", async () => {
      await setup();
      const dialog = await openDialog();
      expect(dialog.queryByRole("radio", { name: "Zip" })).toBeNull();

      pickMode(dialog, "All pages");

      expect(
        (dialog.getByRole("radio", { name: "Zip" }) as HTMLInputElement)
          .checked,
      ).toBe(true);
    });
  });
});

describe("page names in images with an embedded scene (#164)", () => {
  beforeEach(async () => {
    unmountComponent();
    localStorage.clear();
    vi.mocked(fileSave).mockClear();
    vi.mocked(fileSave).mockResolvedValue({ name: "Saved.svg" } as any);
  });

  /** loads pages with a plain shape each, the first one open */
  const setupPages = async (...names: string[]) => {
    await render(<Excalidraw name="Drawing" />);
    act(() => {
      h.app.syncActionResult({
        elements: [],
        appState: {
          ...h.state,
          pages: names.map((name, i) => ({
            ...makePage(`p${i}`, name, "#abcdef", [
              API.createElement({ type: "rectangle", id: `el-${i}` }),
              API.createElement({ type: "ellipse", id: `other-${i}` }),
            ]),
            description: `About ${name}`,
          })),
          activePageId: "p0",
        },
        loadedScene: true,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    });
    API.setAppState({ exportEmbedScene: true });
  };

  const openDialog = async () => {
    API.setAppState({ openDialog: { name: "imageExport" } });
    await waitFor(() =>
      expect(document.querySelector(".ImageExportModal")).not.toBeNull(),
    );
  };

  // SVG only: jsdom's canvas doesn't write real PNG files
  const exportImage = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: "Export to SVG" }),
    );
    await waitFor(() => expect(fileSave).toHaveBeenCalledTimes(1));
    return await vi.mocked(fileSave).mock.calls[0][0];
  };

  it("keeps the page's name and description through export and import", async () => {
    await setupPages("Roadmap", "Notes");
    await openDialog();
    const image = await exportImage();

    await act(async () => {
      await h.app.importPages(image);
    });

    const pages = h.app.getPages();
    expect(pages.map((page) => page.name)).toEqual([
      "Roadmap",
      "Notes",
      "Roadmap (1)",
    ]);
    expect(pages[2].description).toBe("About Roadmap");
    expect(pages[2].settings.viewBackgroundColor).toBe("#abcdef");
    expect(pages[2].elements).toHaveLength(2);
  });

  it("keeps the name of a single-page drawing", async () => {
    await setupPages("Roadmap");
    await openDialog();

    const { appState } = await loadFromBlob(await exportImage(), null, null);

    expect(appState.pages?.map((page) => page.name)).toEqual(["Roadmap"]);
  });

  it("embeds only the selection when exporting only the selection", async () => {
    await setupPages("Roadmap", "Notes");
    API.setAppState({ selectedElementIds: { "el-0": true } });
    await openDialog();

    const { appState } = await loadFromBlob(await exportImage(), null, null);

    expect(
      appState.pages?.map((page) => page.elements.map((el) => el.id)),
    ).toEqual([["el-0"]]);
  });

  it("embeds every page when saving a drawing back to its SVG", async () => {
    await setupPages("Roadmap", "Notes");

    await resaveAsImageWithScene(
      {
        elements: h.elements,
        appState: { ...h.state, pages: h.app.getPages(), activePageId: "p0" },
        files: {},
      },
      { name: "Drawing.excalidraw.svg" } as FileSystemFileHandle,
      "Drawing",
    );

    const { appState } = await loadFromBlob(
      await vi.mocked(fileSave).mock.calls[0][0],
      null,
      null,
    );
    expect(appState.pages?.map((page) => page.name)).toEqual([
      "Roadmap",
      "Notes",
    ]);
  });
});

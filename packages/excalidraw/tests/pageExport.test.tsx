import React from "react";
import { act, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { CaptureUpdateAction } from "@excalidraw/element";

import { actionSaveFileToDisk } from "../actions/actionExport";
import { loadFromBlob } from "../data/blob";
import { fileSave } from "../data/filesystem";
import { Excalidraw } from "../index";
import { createPage } from "../pages";

import { API } from "./helpers/api";
import { render, unmountComponent } from "./test-utils";

import type { BinaryFiles } from "../types";
import type { DrawingPage } from "../pages";

vi.mock("../data/filesystem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/filesystem")>()),
  fileSave: vi.fn(async () => ({ name: "Saved.excalidraw" })),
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

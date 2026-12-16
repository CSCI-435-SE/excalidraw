/**
 * Images on pages other than the open one (#201): they must survive a reload
 * and load when their page is opened, without being fetched up front.
 */
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import {
  act,
  render,
  unmountComponent,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";

import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";
import ExcalidrawApp from "../App";
import { LocalData } from "../data/LocalData";

const { h } = window;

const PAGE_ONE_FILE = "file-page-one" as FileId;
const PAGE_TWO_FILE = "file-page-two" as FileId;

const imageOn = (id: string, fileId: FileId) =>
  API.createElement({
    type: "image",
    id,
    fileId,
    status: "saved",
  } as any);

const seedTwoPagesWithImages = () => {
  const pageOneImage = imageOn("image-one", PAGE_ONE_FILE);
  const pageTwoImage = imageOn("image-two", PAGE_TWO_FILE);
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
    JSON.stringify([pageOneImage]),
  );
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
    JSON.stringify({
      activePageId: "page-1",
      pages: [
        {
          id: "page-1",
          name: "Page 1",
          description: "",
          showThumbnail: true,
          elements: [pageOneImage],
          settings: {},
        },
        {
          id: "page-2",
          name: "Page 2",
          description: "",
          showThumbnail: true,
          elements: [pageTwoImage],
          settings: {},
        },
      ],
    }),
  );
};

const requestedFileIds = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.flatMap((call) => call[0] as FileId[]);

const fileData = (id: FileId): BinaryFileData => ({
  id,
  mimeType: "image/png",
  dataURL: "data:image/png;base64,AAAA" as BinaryFileData["dataURL"],
  created: Date.now(),
});

/** local storage that has every requested file */
const mockStoredFiles = () =>
  vi
    .spyOn(LocalData.fileStorage, "getFiles")
    .mockImplementation(async (ids: FileId[]) => ({
      loadedFiles: ids.map(fileData),
      erroredFiles: new Map(),
    }));

describe("images on inactive pages (#201)", () => {
  beforeEach(() => {
    unmountComponent();
    // the previous drawing's debounced save would otherwise land after this
    // test's seeded drawing
    LocalData.flushSave();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("only the open page's images are fetched on load", async () => {
    const getFiles = vi.spyOn(LocalData.fileStorage, "getFiles");
    seedTwoPagesWithImages();
    await render(<ExcalidrawApp />);

    await waitFor(() =>
      expect(requestedFileIds(getFiles)).toContain(PAGE_ONE_FILE),
    );
    expect(requestedFileIds(getFiles)).not.toContain(PAGE_TWO_FILE);
  });

  it("stale-file cleanup keeps images used on inactive pages", async () => {
    const clearObsoleteFiles = vi
      .spyOn(LocalData.fileStorage, "clearObsoleteFiles")
      .mockResolvedValue(undefined);
    seedTwoPagesWithImages();
    await render(<ExcalidrawApp />);

    await waitFor(() => expect(clearObsoleteFiles).toHaveBeenCalled());
    const { currentFileIds } = clearObsoleteFiles.mock.calls[0][0];
    expect(currentFileIds).toEqual(
      expect.arrayContaining([PAGE_ONE_FILE, PAGE_TWO_FILE]),
    );
  });

  it("opening a page fetches its images", async () => {
    const getFiles = mockStoredFiles();
    seedTwoPagesWithImages();
    await render(<ExcalidrawApp />);
    await waitFor(() =>
      expect(requestedFileIds(getFiles)).toContain(PAGE_ONE_FILE),
    );

    act(() => h.app.selectPage("page-2"));

    await waitFor(() =>
      expect(requestedFileIds(getFiles)).toContain(PAGE_TWO_FILE),
    );
    await waitFor(() => expect(h.app.files[PAGE_TWO_FILE]).toBeDefined());
  });

  it("an image is fetched once, even if asked for again while loading", async () => {
    const getFiles = mockStoredFiles();
    seedTwoPagesWithImages();
    await render(<ExcalidrawApp />);
    await waitFor(() =>
      expect(requestedFileIds(getFiles)).toContain(PAGE_ONE_FILE),
    );

    act(() => {
      h.app.selectPage("page-2");
      h.app.selectPage("page-1");
      h.app.selectPage("page-2");
    });

    await waitFor(() => expect(h.app.files[PAGE_TWO_FILE]).toBeDefined());
    expect(
      requestedFileIds(getFiles).filter((id) => id === PAGE_TWO_FILE),
    ).toHaveLength(1);
  });

  it("saving the drawing loads images of pages never opened, so the file has them", async () => {
    const getFiles = mockStoredFiles();
    seedTwoPagesWithImages();
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.app.files[PAGE_ONE_FILE]).toBeDefined());
    expect(h.app.files[PAGE_TWO_FILE]).toBeUndefined();

    // what the editor passes the host before writing a .excalidraw file
    const progress = h.app.props.onExport!(
      "json",
      {
        elements: h.elements,
        appState: {
          ...h.state,
          pages: h.app.getPagesForPersistence(),
          activePageId: h.app.getActivePageId(),
        },
        files: h.app.files,
      },
      { signal: new AbortController().signal },
    ) as AsyncGenerator;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    for await (const _ of progress) {
      // the progress toast
    }

    expect(requestedFileIds(getFiles)).toContain(PAGE_TWO_FILE);
    expect(h.app.files[PAGE_TWO_FILE]).toBeDefined();
  });
});

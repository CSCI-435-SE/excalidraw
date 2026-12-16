/**
 * Keeping drawings with many pages fast (#201): pages that aren't open aren't
 * processed by the canvas, their thumbnails are drawn only when shown, and
 * their images are only asked for when needed.
 */
import React from "react";
import { act, configure, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { DEFAULT_SIDEBAR } from "@excalidraw/common";

import "@excalidraw/utils/test-utils";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";

import { PAGES_SIDEBAR_TAB } from "../components/DefaultSidebar";
import { Excalidraw } from "../index";
import {
  clearPagePreviewCache,
  getPagePreviewKey,
  prunePagePreviewCache,
  getCachedPagePreview,
  queuePagePreviewRender,
  setCachedPagePreview,
} from "../pagePreviews";
import { exportToCanvas } from "../scene/export";

import { API } from "./helpers/api";
import { Pointer } from "./helpers/ui";
import { render, unmountComponent } from "./test-utils";

import type { DrawingPage } from "../pages";
import type { BinaryFileData, BinaryFiles, UIAppState } from "../types";

vi.mock("../scene/export", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../scene/export")>();
  return { ...actual, exportToCanvas: vi.fn(actual.exportToCanvas) };
});

const { h } = window;
const exportSpy = vi.mocked(exportToCanvas);

configure({ asyncUtilTimeout: 3000 });

// page state and actions are private on App
type PageInternals = {
  pages: readonly DrawingPage[];
  activePageId: string;
  createPage: () => void;
  deletePages: (pageIds: readonly string[]) => void;
};
const pageInternals = () => h.app as unknown as PageInternals;

// ---------------------------------------------------------------------------
// a controllable IntersectionObserver
// ---------------------------------------------------------------------------

const observed = new Map<Element, IntersectionObserverCallback>();

class MockIntersectionObserver {
  constructor(private callback: IntersectionObserverCallback) {}
  observe(element: Element) {
    observed.set(element, this.callback);
  }
  unobserve(element: Element) {
    observed.delete(element);
  }
  disconnect() {
    for (const [element, callback] of observed) {
      if (callback === this.callback) {
        observed.delete(element);
      }
    }
  }
  takeRecords() {
    return [];
  }
}

const previewOf = (pageName: string) => {
  const item = [
    ...document.querySelectorAll<HTMLElement>(".page-navigation__item"),
  ].find((element) => element.textContent?.includes(pageName));
  return item?.querySelector(".page-navigation__preview") ?? null;
};

const setOnScreen = (pageName: string, isOnScreen: boolean) => {
  const preview = previewOf(pageName)!;
  const callback = observed.get(preview);
  if (!callback) {
    throw new Error(`${pageName}'s thumbnail isn't observed`);
  }
  act(() => {
    callback(
      [{ isIntersecting: isOnScreen, target: preview } as any],
      {} as IntersectionObserver,
    );
  });
};

const setAllOnScreen = () => {
  for (const name of ["Page 1", "Page 2", "Page 3"]) {
    setOnScreen(name, true);
  }
};

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** element ids drawn by each thumbnail render since the last clear */
const drawnPages = () =>
  exportSpy.mock.calls.map((call) =>
    (call[0] as readonly ExcalidrawElement[]).map((element) => element.id),
  );

const openPagesPanel = () =>
  act(() => {
    API.setAppState({
      openSidebar: { name: DEFAULT_SIDEBAR.name, tab: PAGES_SIDEBAR_TAB },
    });
  });

const closePagesPanel = () =>
  act(() => {
    API.setAppState({ openSidebar: null });
  });

const IMAGE_FILE = "file-on-page-3" as FileId;

/**
 * Page 1: a rectangle, page 2: an ellipse, page 3: an image whose file isn't
 * loaded. Page 1 is open.
 */
const renderThreePages = async (
  onImagesNeeded?: (elements: readonly ExcalidrawElement[]) => void,
) => {
  await render(
    <Excalidraw
      initialData={{ elements: [] }}
      onImagesNeeded={onImagesNeeded}
    />,
  );
  API.updateScene({
    elements: [API.createElement({ type: "rectangle", id: "rect-1" })],
  });
  act(() => pageInternals().createPage());
  API.updateScene({
    elements: [API.createElement({ type: "ellipse", id: "ellipse-2" })],
  });
  act(() => pageInternals().createPage());
  API.updateScene({
    elements: [
      API.createElement({
        type: "image",
        id: "image-3",
        fileId: IMAGE_FILE,
        status: "saved",
      } as any),
    ],
  });
  const [page1, page2, page3] = pageInternals().pages;
  act(() => h.app.selectPage(page1.id));
  return { page1, page2, page3 };
};

describe("pages that aren't open (#201)", () => {
  beforeEach(() => {
    unmountComponent();
    localStorage.clear();
    clearPagePreviewCache();
    observed.clear();
    exportSpy.mockClear();
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // -------------------------------------------------------------------------
  // Criteria A
  // -------------------------------------------------------------------------

  describe("AC-A: only the open page is processed by the canvas", () => {
    it("the scene holds only the open page's elements", async () => {
      const { page2 } = await renderThreePages();

      expect(h.elements.map((element) => element.id)).toEqual(["rect-1"]);

      act(() => h.app.selectPage(page2.id));
      expect(h.elements.map((element) => element.id)).toEqual(["ellipse-2"]);
    });

    it("clicking where another page's element is selects nothing", async () => {
      const { page1, page2 } = await renderThreePages();
      act(() => h.app.selectPage(page2.id));
      // move page 2's ellipse away, so page 1's rectangle spot is empty here
      API.updateScene({
        elements: h.elements.map((element) => ({
          ...element,
          x: 500,
          y: 500,
        })),
      });
      act(() => h.app.selectPage(page1.id));
      const rectangle = h.elements[0];
      act(() => h.app.selectPage(page2.id));

      const mouse = new Pointer("mouse");
      mouse.clickAt(rectangle.x + 5, rectangle.y + 5);

      expect(Object.keys(h.state.selectedElementIds)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Criteria B
  // -------------------------------------------------------------------------

  describe("AC-B: thumbnails are drawn lazily", () => {
    it("nothing is drawn while the pages panel is closed", async () => {
      await renderThreePages();
      await wait(500);

      expect(exportSpy).not.toHaveBeenCalled();
    });

    it("a thumbnail isn't drawn until its page is on screen in the panel", async () => {
      await renderThreePages();
      openPagesPanel();
      await wait(500);
      expect(exportSpy).not.toHaveBeenCalled();

      setOnScreen("Page 2", true);

      await waitFor(() => expect(drawnPages()).toEqual([["ellipse-2"]]));
    });

    it("editing a page redraws only that page's thumbnail", async () => {
      await renderThreePages();
      openPagesPanel();
      setAllOnScreen();
      await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(3));
      exportSpy.mockClear();

      API.updateScene({
        elements: [
          ...h.elements,
          API.createElement({ type: "diamond", id: "diamond-1" }),
        ],
      });

      await waitFor(() =>
        expect(drawnPages()).toEqual([["rect-1", "diamond-1"]]),
      );
      await wait(500);
      expect(exportSpy).toHaveBeenCalledTimes(1);
    });

    it("panning the canvas doesn't redraw thumbnails", async () => {
      await renderThreePages();
      openPagesPanel();
      setAllOnScreen();
      await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(3));
      exportSpy.mockClear();

      act(() => {
        API.setAppState({ scrollX: 300, scrollY: -200 });
      });
      await wait(500);

      expect(exportSpy).not.toHaveBeenCalled();
    });

    it("an image loading redraws only the thumbnail of the page using it", async () => {
      await renderThreePages();
      openPagesPanel();
      setAllOnScreen();
      await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(3));
      exportSpy.mockClear();

      act(() => {
        h.app.addFiles([
          {
            id: IMAGE_FILE,
            mimeType: "image/png",
            dataURL: "data:image/png;base64,AAAA" as BinaryFileData["dataURL"],
            created: Date.now(),
          },
        ]);
      });

      await waitFor(() => expect(drawnPages()).toEqual([["image-3"]]));
      await wait(500);
      expect(exportSpy).toHaveBeenCalledTimes(1);
    });

    it("reopening the panel reuses the thumbnails already drawn", async () => {
      await renderThreePages();
      openPagesPanel();
      setAllOnScreen();
      await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(3));
      exportSpy.mockClear();

      closePagesPanel();
      openPagesPanel();
      setAllOnScreen();
      await wait(500);

      expect(exportSpy).not.toHaveBeenCalled();
      expect(previewOf("Page 2")?.tagName).toBe("IMG");
    });

    it("a page scrolled out of view isn't redrawn until it's back", async () => {
      const { page2 } = await renderThreePages();
      openPagesPanel();
      setAllOnScreen();
      await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(3));

      setOnScreen("Page 2", false);
      act(() => h.app.selectPage(page2.id));
      API.updateScene({
        elements: [
          ...h.elements,
          API.createElement({ type: "diamond", id: "diamond-2" }),
        ],
      });
      exportSpy.mockClear();
      await wait(500);
      expect(exportSpy).not.toHaveBeenCalled();

      setOnScreen("Page 2", true);
      await waitFor(() =>
        expect(drawnPages()).toEqual([["ellipse-2", "diamond-2"]]),
      );
    });

    it("a thumbnail that never finishes drawing doesn't block the others", async () => {
      const drawn: string[] = [];
      void queuePagePreviewRender(() => new Promise<void>(() => {}));
      const next = queuePagePreviewRender(async () => {
        drawn.push("next");
      });

      await act(() => next);

      expect(drawn).toEqual(["next"]);
    });

    it("thumbnails of deleted pages are forgotten", async () => {
      setCachedPagePreview("kept", "key", "data:kept");
      setCachedPagePreview("deleted", "key", "data:deleted");

      prunePagePreviewCache(["kept"]);

      expect(getCachedPagePreview("kept", "key")).toBe("data:kept");
      expect(getCachedPagePreview("deleted", "key")).toBeUndefined();
    });

    it("a thumbnail's key ignores other pages' images and the viewport", () => {
      const image = API.createElement({
        type: "image",
        fileId: IMAGE_FILE,
        status: "saved",
      } as any);
      const page = {
        id: "page",
        name: "Page",
        description: "",
        showThumbnail: true,
        elements: [image],
        settings: { viewBackgroundColor: "#fff" },
      } as unknown as DrawingPage;
      const appState = h.state as unknown as UIAppState;
      const key = (files: BinaryFiles, state = appState) =>
        getPagePreviewKey({ page, files, appState: state });
      const file = (id: string) =>
        ({ id, dataURL: "data:", mimeType: "image/png", created: 1 } as any);

      const before = key({});
      expect(key({ other: file("other") } as BinaryFiles)).toBe(before);
      expect(
        key({}, { ...appState, scrollX: 999 } as unknown as UIAppState),
      ).toBe(before);
      expect(key({ [IMAGE_FILE]: file(IMAGE_FILE) } as BinaryFiles)).not.toBe(
        before,
      );
    });
  });

  // -------------------------------------------------------------------------
  // Criteria C (editor side; loading is the host's, see excalidraw-app)
  // -------------------------------------------------------------------------

  describe("AC-C: images of pages that aren't open are asked for when needed", () => {
    it("aren't asked for on load", async () => {
      const onImagesNeeded = vi.fn();
      await renderThreePages(onImagesNeeded);
      onImagesNeeded.mockClear();
      await wait(300);

      expect(onImagesNeeded).not.toHaveBeenCalled();
    });

    it("are asked for when their page is opened", async () => {
      const onImagesNeeded = vi.fn();
      const { page3 } = await renderThreePages(onImagesNeeded);
      onImagesNeeded.mockClear();

      act(() => h.app.selectPage(page3.id));

      expect(onImagesNeeded).toHaveBeenCalledTimes(1);
      expect(
        onImagesNeeded.mock.calls[0][0].map(
          (element: ExcalidrawElement) => element.id,
        ),
      ).toEqual(["image-3"]);
    });

    it("are asked for when their page's thumbnail is shown", async () => {
      const onImagesNeeded = vi.fn();
      await renderThreePages(onImagesNeeded);
      onImagesNeeded.mockClear();
      openPagesPanel();

      setOnScreen("Page 3", true);

      await waitFor(() =>
        expect(
          onImagesNeeded.mock.calls.flatMap(([elements]) =>
            elements.map((element: ExcalidrawElement) => element.id),
          ),
        ).toContain("image-3"),
      );
    });

    it("loaded images aren't asked for again", async () => {
      const onImagesNeeded = vi.fn();
      const { page3 } = await renderThreePages(onImagesNeeded);
      act(() => {
        h.app.addFiles([
          {
            id: IMAGE_FILE,
            mimeType: "image/png",
            dataURL: "data:image/png;base64,AAAA" as BinaryFileData["dataURL"],
            created: Date.now(),
          },
        ]);
      });
      onImagesNeeded.mockClear();

      act(() => h.app.selectPage(page3.id));

      expect(onImagesNeeded).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Criteria D (editor side)
  // -------------------------------------------------------------------------

  describe("AC-D: pages that weren't drawn or loaded keep everything", () => {
    it("opening a page shows all of its elements, unchanged", async () => {
      const { page3 } = await renderThreePages();
      const stored = pageInternals().pages.find(
        (page) => page.id === page3.id,
      )!.elements;

      act(() => h.app.selectPage(page3.id));

      expect(h.elements).toEqual(stored);
    });
  });
});

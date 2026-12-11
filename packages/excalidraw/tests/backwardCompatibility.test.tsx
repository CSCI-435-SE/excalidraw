import React from "react";
import { act, configure, waitFor } from "@testing-library/react";

import "@excalidraw/utils/test-utils";

import { EXPORT_DATA_TYPES, KEYS, MIME_TYPES } from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { loadFromBlob } from "../data/blob";
import { serializeAsJSON } from "../data/json";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { Keyboard, UI } from "./helpers/ui";
import { render, unmountComponent } from "./test-utils";

import type { DrawingPage } from "../pages";

const { h } = window;

configure({ asyncUtilTimeout: 5000 });

type PageInternals = {
  pages: readonly DrawingPage[];
  createPage: () => void;
  selectPage: (pageId: string) => void;
  getPagesForPersistence: () => readonly DrawingPage[];
};

const pageInternals = () => h.app as unknown as PageInternals;

/** element properties that must survive every conversion */
const PRESERVED_PROPS = [
  "id",
  "type",
  "x",
  "y",
  "width",
  "height",
  "angle",
  "strokeColor",
  "backgroundColor",
  "fillStyle",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
  "groupIds",
  "roundness",
  "locked",
  "link",
] as const;

const pick = (element: ExcalidrawElement) =>
  Object.fromEntries(
    PRESERVED_PROPS.map((prop) => [
      prop,
      element[prop as keyof typeof element],
    ]),
  );

const ids = (elements: readonly { id: string }[]) =>
  elements.map(({ id }) => id);

/** the current drawing, saved the way File → Save does */
const saveDrawing = () =>
  serializeAsJSON(
    h.elements,
    {
      ...h.state,
      pages: pageInternals().getPagesForPersistence(),
      activePageId: h.app.getActivePageId(),
    },
    {},
    "local",
  );

/**
 * What a version that predates pages (#157) sees in a saved file: it doesn't
 * know `appState.pages`, so it drops it and reads the top-level `elements`.
 */
const stripPages = (json: string) => {
  const data = JSON.parse(json);
  delete data.appState.pages;
  delete data.appState.activePageId;
  return JSON.stringify(data);
};

/** opens a drawing file in the current version, as dropping it does */
const openInCurrentVersion = async (json: string) => {
  await API.drop([
    {
      kind: "file",
      file: new Blob([json], { type: MIME_TYPES.excalidraw }),
    },
  ]);
};

const rect = (id: string, x: number, y: number, strokeColor: string) =>
  API.createElement({
    type: "rectangle",
    id,
    x,
    y,
    width: 120,
    height: 80,
    strokeColor,
    backgroundColor: "#ffec99",
    fillStyle: "solid",
  });

/**
 * Three pages; pages 1 and 2 have elements at the same canvas position, so
 * the flattened drawing overlaps. Page 2 is left open.
 */
const createThreePageDrawing = async () => {
  await render(<Excalidraw initialData={{ elements: [] }} />);
  const pageElements = [
    [rect("p1-a", 0, 0, "#e03131"), rect("p1-b", 300, 0, "#e03131")],
    [rect("p2-a", 0, 0, "#1971c2")],
    [rect("p3-a", -200, 150, "#2f9e44"), rect("p3-b", 50, 400, "#2f9e44")],
  ];

  const pageIds: string[] = [];
  pageElements.forEach((elements, index) => {
    if (index > 0) {
      act(() => pageInternals().createPage());
    }
    pageIds.push(h.app.getActivePageId());
    API.setElements(elements);
  });
  act(() => pageInternals().selectPage(pageIds[1]));
  await waitFor(() => expect(ids(h.elements)).toEqual(["p2-a"]));

  return { pageIds, pageElements, allElements: pageElements.flat() };
};

describe("backward compatibility of multi-page drawings (#166)", () => {
  beforeEach(() => {
    unmountComponent();
    localStorage.clear();
  });

  describe("saving for older versions", () => {
    it("D: a single-page save has the page's elements at the top level", async () => {
      await render(<Excalidraw initialData={{ elements: [] }} />);
      const elements = [rect("a", 0, 0, "#000"), rect("b", 200, 0, "#000")];
      API.setElements(elements);

      const saved = JSON.parse(saveDrawing());

      expect(saved.appState.pages).toHaveLength(1);
      expect(ids(saved.elements)).toEqual(["a", "b"]);
      expect(ids(saved.elements)).toEqual(
        ids(saved.appState.pages[0].elements),
      );
    });

    it("E: a multi-page save has every page's elements at the top level, in place", async () => {
      const { allElements } = await createThreePageDrawing();

      const saved = JSON.parse(saveDrawing());

      // inactive pages too, in page order
      expect(ids(saved.elements)).toEqual([
        "p1-a",
        "p1-b",
        "p2-a",
        "p3-a",
        "p3-b",
      ]);
      // original canvas coordinates: p1-a and p2-a overlap
      expect(saved.elements.map(pick)).toEqual(allElements.map(pick));
      // the pages are still saved for the current version
      expect(
        saved.appState.pages.map((page: DrawingPage) => ids(page.elements)),
      ).toEqual([["p1-a", "p1-b"], ["p2-a"], ["p3-a", "p3-b"]]);
    });

    it("an older version loading the save gets every element, unchanged", async () => {
      const { allElements } = await createThreePageDrawing();

      const restored = await loadFromBlob(
        new Blob([stripPages(saveDrawing())]),
        null,
        null,
      );

      expect(restored.appState.pages).toBeUndefined();
      const restoredIds = ids(restored.elements);
      expect(new Set(restoredIds).size).toBe(restoredIds.length);
      expect(restored.elements.map(pick)).toEqual(allElements.map(pick));
    });

    it("database saves (share links) are unchanged", async () => {
      await createThreePageDrawing();

      const saved = JSON.parse(
        serializeAsJSON(
          h.elements,
          {
            ...h.state,
            pages: pageInternals().getPagesForPersistence(),
            activePageId: h.app.getActivePageId(),
          },
          {},
          "database",
        ),
      );

      expect(ids(saved.elements)).toEqual(["p2-a"]);
    });
  });

  describe("F: reopening converted drawings", () => {
    it("restores pages from appState.pages without duplicating the top-level elements", async () => {
      const { pageIds, allElements } = await createThreePageDrawing();
      const json = saveDrawing();

      unmountComponent();
      await render(<Excalidraw initialData={{ elements: [] }} />);
      await openInCurrentVersion(json);

      await waitFor(() => expect(pageInternals().pages).toHaveLength(3));
      const pages = pageInternals().getPagesForPersistence();
      expect(pages.map(({ id }) => id)).toEqual(pageIds);
      expect(pages.map((page) => ids(page.elements))).toEqual([
        ["p1-a", "p1-b"],
        ["p2-a"],
        ["p3-a", "p3-b"],
      ]);
      expect(h.app.getActivePageId()).toBe(pageIds[1]);
      expect(ids(h.elements)).toEqual(["p2-a"]);
      // nothing loaded twice
      expect(pages.flatMap((page) => page.elements)).toHaveLength(
        allElements.length,
      );
      expect(pages.flatMap((page) => page.elements).map(pick)).toEqual(
        allElements.map(pick),
      );
    });

    it("a drawing re-saved by an older version reopens as one page with every element", async () => {
      const { allElements } = await createThreePageDrawing();
      // an older version keeps only the top-level elements when it saves
      const resavedByOlderVersion = stripPages(saveDrawing());

      unmountComponent();
      await render(<Excalidraw initialData={{ elements: [] }} />);
      await openInCurrentVersion(resavedByOlderVersion);

      await waitFor(() => expect(ids(h.elements)).toHaveLength(5));
      expect(pageInternals().pages).toHaveLength(1);
      expect(h.elements.map(pick)).toEqual(allElements.map(pick));
    });
  });

  describe("legacy drawings (A, B, C)", () => {
    /** a drawing saved before pages existed (#157) */
    const legacyDrawing = {
      type: EXPORT_DATA_TYPES.excalidraw,
      version: 2,
      source: "https://excalidraw.com",
      elements: [
        {
          id: "legacy-rect",
          type: "rectangle",
          x: 100,
          y: 50,
          width: 200,
          height: 100,
          angle: 0,
          strokeColor: "#c92a2a",
          backgroundColor: "#a5d8ff",
          fillStyle: "hachure",
          strokeWidth: 2,
          strokeStyle: "dashed",
          roughness: 2,
          opacity: 80,
          groupIds: [],
          frameId: null,
          roundness: { type: 3 },
          seed: 1,
          version: 3,
          versionNonce: 1,
          isDeleted: false,
          boundElements: null,
          updated: 1,
          link: null,
          locked: false,
        },
        {
          id: "legacy-text",
          type: "text",
          x: 400,
          y: 60,
          width: 60,
          height: 25,
          angle: 0,
          strokeColor: "#1971c2",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 1,
          strokeStyle: "solid",
          roughness: 1,
          opacity: 100,
          groupIds: [],
          frameId: null,
          roundness: null,
          seed: 2,
          version: 2,
          versionNonce: 2,
          isDeleted: false,
          boundElements: null,
          updated: 1,
          link: null,
          locked: false,
          text: "hello",
          originalText: "hello",
          fontSize: 20,
          fontFamily: 1,
          textAlign: "left",
          verticalAlign: "top",
          containerId: null,
          lineHeight: 1.25,
          baseline: 18,
        },
        {
          id: "legacy-arrow",
          type: "arrow",
          x: 100,
          y: 300,
          width: 200,
          height: 50,
          angle: 0,
          strokeColor: "#000000",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 1,
          strokeStyle: "solid",
          roughness: 0,
          opacity: 100,
          groupIds: [],
          frameId: null,
          roundness: { type: 2 },
          seed: 3,
          version: 2,
          versionNonce: 3,
          isDeleted: false,
          boundElements: null,
          updated: 1,
          link: null,
          locked: false,
          points: [
            [0, 0],
            [200, 50],
          ],
          lastCommittedPoint: null,
          startBinding: null,
          endBinding: null,
          startArrowhead: null,
          endArrowhead: "arrow",
        },
      ],
      appState: { viewBackgroundColor: "#ffffff", gridSize: null },
      files: {},
    };

    const legacyJSON = JSON.stringify(legacyDrawing);

    const openLegacyDrawing = async () => {
      await render(
        <Excalidraw
          initialData={{ elements: [] }}
          handleKeyboardGlobally={true}
        />,
      );
      await openInCurrentVersion(legacyJSON);
      await waitFor(() => expect(h.elements).toHaveLength(3));
    };

    it("A/B: opens as a single page with the elements loading produced before pages", async () => {
      // the shared loading code (restore) is what master ran before #157
      const { elements: expected } = await loadFromBlob(
        new Blob([legacyJSON]),
        null,
        null,
      );

      await openLegacyDrawing();

      const pages = pageInternals().getPagesForPersistence();
      expect(pages).toHaveLength(1);
      expect(ids(pages[0].elements)).toEqual([
        "legacy-rect",
        "legacy-text",
        "legacy-arrow",
      ]);
      expect(h.elements.map(pick)).toEqual(expected.map(pick));
      expect(
        h.elements.map((element) => ({
          ...("text" in element && {
            text: element.text,
            fontSize: element.fontSize,
            fontFamily: element.fontFamily,
          }),
          ...("points" in element && { points: element.points }),
        })),
      ).toEqual(
        expected.map((element) => ({
          ...("text" in element && {
            text: element.text,
            fontSize: element.fontSize,
            fontFamily: element.fontFamily,
          }),
          ...("points" in element && { points: element.points }),
        })),
      );
      // the fixture's own values are kept
      const legacyRect = h.elements.find(({ id }) => id === "legacy-rect")!;
      expect(legacyRect).toMatchObject({
        x: 100,
        y: 50,
        width: 200,
        height: 100,
        strokeColor: "#c92a2a",
        backgroundColor: "#a5d8ff",
        fillStyle: "hachure",
        strokeStyle: "dashed",
        opacity: 80,
      });
    });

    it("C: converted elements can be selected, moved, resized and deleted", async () => {
      await openLegacyDrawing();
      const legacyRect = h.app.scene
        .getNonDeletedElementsMap()
        .get("legacy-rect")!;

      API.setSelectedElements([legacyRect]);
      expect(API.getSelectedElements().map(({ id }) => id)).toEqual([
        "legacy-rect",
      ]);

      Keyboard.keyPress(KEYS.ARROW_RIGHT);
      expect(API.getElement(legacyRect)).toMatchObject({ x: 101, y: 50 });

      // UI.resize treats scene coordinates as screen coordinates
      API.setAppState({ scrollX: 0, scrollY: 0 });
      UI.resize(API.getElement(legacyRect), "se", [40, 20]);
      expect(API.getElement(legacyRect).width).toBeCloseTo(240);
      expect(API.getElement(legacyRect).height).toBeCloseTo(120);

      API.setSelectedElements([
        h.app.scene.getNonDeletedElementsMap().get("legacy-rect")!,
      ]);
      Keyboard.keyPress(KEYS.DELETE);
      expect(API.getElement(legacyRect).isDeleted).toBe(true);
      expect(
        h.elements.filter((element) => !element.isDeleted).map(({ id }) => id),
      ).toEqual(["legacy-text", "legacy-arrow"]);
    });
  });
});

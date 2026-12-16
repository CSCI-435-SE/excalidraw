/**
 * Page thumbnails without the load-time cost (#201):
 *
 * - a thumbnail is only drawn while its entry is on screen in the pages panel
 * - drawn thumbnails are cached, so reopening the panel or scrolling back
 *   doesn't draw them again
 * - a thumbnail is only redrawn when something it shows changes (its page's
 *   elements, background, theme, its images, who is hidden), not on every
 *   change to the drawing
 * - thumbnails are drawn one at a time, so opening the panel on a drawing
 *   with many pages doesn't block editing
 */
import { useEffect, useState } from "react";

import {
  hashElementsVersion,
  isInitializedImageElement,
} from "@excalidraw/element";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";

import type { DrawingPage } from "./pages";
import type { BinaryFiles, UIAppState } from "./types";

/** how far outside the panel's visible area a thumbnail starts drawing */
export const PAGE_PREVIEW_VISIBILITY_MARGIN = "200px";

// ---------------------------------------------------------------------------
// what a thumbnail shows
// ---------------------------------------------------------------------------

const identities = new WeakMap<object, number>();
let nextIdentity = 1;

/** a number that changes when the object is replaced */
const identityOf = (value: object | null | undefined) => {
  if (!value) {
    return 0;
  }
  let identity = identities.get(value);
  if (!identity) {
    identity = nextIdentity++;
    identities.set(value, identity);
  }
  return identity;
};

/**
 * A page's elements. Not cached per array: the open page's elements are
 * changed in place while it's edited.
 */
const hashPageElements = (elements: readonly ExcalidrawElement[]) =>
  `${elements.length}:${hashElementsVersion(elements)}`;

/** files used by the page's (non-deleted) images */
export const getPageImageFileIds = (
  elements: readonly ExcalidrawElement[],
): FileId[] => {
  const fileIds = new Set<FileId>();
  for (const element of elements) {
    if (isInitializedImageElement(element) && !element.isDeleted) {
      fileIds.add(element.fileId);
    }
  }
  return [...fileIds];
};

export type PagePreviewInput = {
  page: DrawingPage;
  files: BinaryFiles;
  appState: UIAppState;
};

/**
 * Everything a page's thumbnail depends on. Equal keys mean the thumbnail
 * would look the same, so it isn't drawn again.
 */
export const getPagePreviewKey = ({
  page,
  files,
  appState,
}: PagePreviewInput) =>
  [
    hashPageElements(page.elements),
    page.settings.viewBackgroundColor,
    page.settings.frameRendering?.enabled,
    page.settings.frameRendering?.name,
    page.settings.frameRendering?.outline,
    page.settings.frameRendering?.clip,
    appState.theme,
    appState.exportWithDarkMode,
    // what this client hides (#167, #80)
    identityOf(appState.hiddenCollaboratorIds),
    identityOf(appState.collaboratorDirectory),
    appState.openPageId ? "room" : "",
    // only this page's images: another page's image loading doesn't redraw it
    ...getPageImageFileIds(page.elements).map(
      (fileId) => `${fileId}:${identityOf(files[fileId])}`,
    ),
  ].join("|");

// ---------------------------------------------------------------------------
// cache
// ---------------------------------------------------------------------------

type CachedPreview = { key: string; url: string | null };

const previewCache = new Map<string, CachedPreview>();

/** the cached thumbnail if it's still up to date, otherwise `undefined` */
export const getCachedPagePreview = (pageId: string, key: string) => {
  const cached = previewCache.get(pageId);
  return cached?.key === key ? cached.url : undefined;
};

/** the last thumbnail drawn for the page, even if it's out of date */
export const getLastPagePreview = (pageId: string) =>
  previewCache.get(pageId)?.url ?? null;

export const setCachedPagePreview = (
  pageId: string,
  key: string,
  url: string | null,
) => {
  previewCache.set(pageId, { key, url });
};

/** forgets thumbnails of pages that no longer exist */
export const prunePagePreviewCache = (pageIds: Iterable<string>) => {
  const existing = new Set(pageIds);
  for (const pageId of previewCache.keys()) {
    if (!existing.has(pageId)) {
      previewCache.delete(pageId);
    }
  }
};

/** forgets every thumbnail and queued render (tests) */
export const clearPagePreviewCache = () => {
  previewCache.clear();
  renderQueue = Promise.resolve();
};

// ---------------------------------------------------------------------------
// drawing one thumbnail at a time
// ---------------------------------------------------------------------------

/**
 * How long the queue waits for one thumbnail before moving on, so a render
 * that never finishes (e.g. an image that never loads) doesn't hold up the
 * others. That thumbnail still shows if its render finishes later.
 */
export const PAGE_PREVIEW_RENDER_TIMEOUT = 2000;

let renderQueue: Promise<void> = Promise.resolve();

/**
 * Runs `render` after the thumbnails queued before it. A thumbnail whose
 * entry is gone by then should return without drawing.
 */
export const queuePagePreviewRender = (render: () => Promise<void>) => {
  const next = renderQueue.then(() => {
    let timeout: number | undefined;
    return Promise.race([
      render().catch((error: unknown) => {
        console.error("Failed to render page preview", error);
      }),
      new Promise<void>((resolve) => {
        timeout = window.setTimeout(resolve, PAGE_PREVIEW_RENDER_TIMEOUT);
      }),
    ]).finally(() => window.clearTimeout(timeout));
  });
  renderQueue = next;
  return next;
};

// ---------------------------------------------------------------------------
// visibility
// ---------------------------------------------------------------------------

/**
 * Whether the element is within (or near) the visible part of its scroll
 * container. Without IntersectionObserver, everything counts as visible.
 */
export const useIsOnScreen = (
  element: Element | null,
  rootMargin = PAGE_PREVIEW_VISIBILITY_MARGIN,
) => {
  const [isOnScreen, setIsOnScreen] = useState(
    () => typeof IntersectionObserver === "undefined",
  );

  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) {
          setIsOnScreen(entry.isIntersecting);
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, rootMargin]);

  return isOnScreen;
};

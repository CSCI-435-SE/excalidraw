import { nanoid } from "nanoid";

import {
  duplicateElements,
  isImageElement,
  isNonDeletedElement,
  PAGE_ID_KEY,
} from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { getDefaultAppState } from "./appState";
import { restoreElements } from "./data/restore";
import { t } from "./i18n";
import {
  createPage,
  getDuplicatePageName,
  getNextDefaultPageName,
  getPageSettings,
  normalizePageName,
  PAGE_DESCRIPTION_MAX_LENGTH,
  PAGE_NAME_MAX_LENGTH,
} from "./pages";

import type { AppState } from "./types";
import type { DrawingPage } from "./pages";

type LoadedScene = {
  elements?: readonly ExcalidrawElement[] | null;
  appState?: Partial<AppState> | null;
};

const isPageRecord = (page: any): page is DrawingPage =>
  typeof page?.id === "string" && Array.isArray(page.elements);

/**
 * The pages of a loaded drawing. Drawings from before pages existed become a
 * single page.
 */
export const getScenePages = ({
  elements,
  appState,
}: LoadedScene): DrawingPage[] => {
  const pages = Array.isArray(appState?.pages)
    ? appState.pages.filter(isPageRecord).map((page) => ({
        ...page,
        elements: restoreElements(page.elements, null, {
          repairBindings: true,
          deleteInvisibleElements: true,
        }),
        settings: {
          ...getPageSettings(getDefaultAppState()),
          ...page.settings,
        },
      }))
    : [];
  return pages.length
    ? pages
    : [
        {
          ...createPage(nanoid(), getNextDefaultPageName([], t("labels.page"))),
          elements: elements || [],
          settings: getPageSettings({
            ...getDefaultAppState(),
            ...(appState || {}),
          }),
        },
      ];
};

/**
 * Copies of a loaded drawing's pages, ready to add next to `existingPages`
 * (#164). Pages, elements and groups get new ids, so they can't overwrite
 * anything, even if the file was exported from this very drawing. Names that
 * are taken get a number, as when duplicating a page.
 *
 * Throws if the file has a broken page, rather than importing only the rest.
 */
export const getPagesToImport = (
  scene: LoadedScene,
  existingPages: readonly DrawingPage[],
  isCollaborating: boolean,
): DrawingPage[] => {
  const pageRecords = scene.appState?.pages;
  if (Array.isArray(pageRecords) && !pageRecords.every(isPageRecord)) {
    throw new Error("Error: invalid file");
  }

  const imported: DrawingPage[] = [];
  for (const page of getScenePages(scene)) {
    const id = nanoid();
    const takenNames = [...existingPages, ...imported];
    // files can be edited by hand, so the text isn't known to be valid
    const name =
      typeof page.name === "string"
        ? page.name.trim().slice(0, PAGE_NAME_MAX_LENGTH)
        : "";
    const isNameTaken = takenNames.some(
      (other) => normalizePageName(other.name) === normalizePageName(name),
    );

    const { duplicatedElements } = duplicateElements({
      type: "everything",
      elements: page.elements.filter(isNonDeletedElement),
      overrides: isCollaborating
        ? ({ duplicateElement }) => ({
            // in a room, elements carry the id of the page they're on (#167)
            customData: { ...duplicateElement.customData, [PAGE_ID_KEY]: id },
            // not uploaded to this room yet, so others can't load it yet
            ...(isImageElement(duplicateElement) && { status: "pending" }),
          })
        : undefined,
    });

    imported.push({
      id,
      name: !name
        ? getNextDefaultPageName(takenNames, t("labels.page"))
        : isNameTaken
        ? getDuplicatePageName(takenNames, name)
        : name,
      description:
        typeof page.description === "string"
          ? page.description.slice(0, PAGE_DESCRIPTION_MAX_LENGTH)
          : "",
      showThumbnail: page.showThumbnail !== false,
      elements: duplicatedElements,
      settings: getPageSettings(page.settings),
    });
  }
  return imported;
};

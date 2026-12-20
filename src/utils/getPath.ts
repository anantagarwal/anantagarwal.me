import { BLOG_PATH, BOOK_PATH } from "@/content.config";
import { slugifyStr } from "./slugify";

/**
 * Resolve a content collection entry's URL path.
 */
function getCollectionPath(
  collectionDir: string,
  baseUrl: string,
  id: string,
  filePath: string | undefined,
  includeBase = true
) {
  const pathSegments = filePath
    ?.replace(collectionDir, "")
    .split("/")
    .filter(path => path !== "") // remove empty string in the segments ["", "other-path"] <- empty string will be removed
    .filter(path => !path.startsWith("_")) // exclude directories start with underscore "_"
    .slice(0, -1) // remove the last segment_ file name_ since it's unnecessary
    .map(segment => slugifyStr(segment)); // slugify each segment path

  const basePath = includeBase ? baseUrl : "";

  // Making sure `id` does not contain the directory
  const entryId = id.split("/");
  const slug = entryId.length > 0 ? entryId.slice(-1) : entryId;

  // If not inside the sub-dir, simply return the file path
  if (!pathSegments || pathSegments.length < 1) {
    return [basePath, slug].join("/");
  }

  return [basePath, ...pathSegments, slug].join("/");
}

/**
 * Get full path of a blog post
 * @param id - id of the blog post (aka slug)
 * @param filePath - the blog post full file location
 * @param includeBase - whether to include `/posts` in return value
 * @returns blog post path
 */
export function getPath(
  id: string,
  filePath: string | undefined,
  includeBase = true
) {
  return getCollectionPath(BLOG_PATH, "/posts", id, filePath, includeBase);
}

/**
 * Get full path of a book entry
 * @param id - id of the book entry (aka slug)
 * @param filePath - the book entry full file location
 * @param includeBase - whether to include `/books` in return value
 * @returns book page path
 */
export function getBookPath(
  id: string,
  filePath: string | undefined,
  includeBase = true
) {
  return getCollectionPath(BOOK_PATH, "/books", id, filePath, includeBase);
}

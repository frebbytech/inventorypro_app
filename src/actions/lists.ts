"use server";

import { isListName, loadExportBatch } from "@/lib/lists";
import { loadSearchParams } from "@/lib/searchparams";
import { getCurrentUser } from "./_actions";

/** The next rows of a list for an Excel, CSV or PDF file, with the filters of the page. */
export async function getExportRows(
  list: string,
  search: string,
  offset: number,
): Promise<object[]> {
  if (!isListName(list)) return [];
  return loadExportBatch(list, await getCurrentUser(), loadSearchParams(String(search)), offset);
}

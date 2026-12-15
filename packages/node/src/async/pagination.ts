/**
 * Returns the cursor of the next page, or `null` on the last page. On the last page, the API sets
 * `next_page_cursor` to `null` or leaves the field out.
 */
export function nextCursor(response: { next_page_cursor?: string | null | undefined }): string | null {
  return response.next_page_cursor ?? null;
}

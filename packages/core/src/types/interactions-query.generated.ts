/**
 * Interactions REST API query parameters, generated from the Interactions operations of the OpenAPI document of the API.
 * Internal: the SDK takes them as options of its own, and does not export these types.
 * Do not edit.
 */

/**
 * The query parameters of `GET /v1/interactions`.
 */
export interface ListInteractionsQuery {
  /**
   * The maximum number of interactions that the server returns in one page. The server ignores `limit` when the client sets `cursor`, and uses the limit of the request that returned the first page.
   * @minimum 1
   * @maximum 1000
   * @default 100
   */
  limit?: number | undefined;
  /**
   * The `next_page_cursor` of the previous page. If the client leaves out `cursor`, the server returns the first page.
   */
  cursor?: string | null | undefined;
}
/**
 * The query parameters of `DELETE /v1/interactions/{interaction_id}`.
 */
export interface DeleteInteractionQuery {
  /**
   * If `true`, the server deletes the interaction even if other interactions resumed it.
   * @default false
   */
  detach_continuations?: boolean | undefined;
}
/**
 * The query parameters of `GET /v1/interactions/{interaction_id}/transcript`.
 */
export interface GetInteractionTranscriptQuery {
  /**
   * The maximum number of transcript items that the server returns in one page. The server ignores `limit` when the client sets `cursor`, and uses the limit of the request that returned the first page.
   * @minimum 1
   * @maximum 1000
   * @default 100
   */
  limit?: number | undefined;
  /**
   * The order of the items. With `sequence_asc`, the server returns the oldest items first, and with `sequence_desc`, the most recent items first. The server ignores `sort` when the client sets `cursor`, and keeps the order of the request that returned the first page.
   * @default "sequence_asc"
   */
  sort?: 'sequence_asc' | 'sequence_desc' | undefined;
  /**
   * The `next_page_cursor` of the previous page. If the client leaves out `cursor`, the server returns the first page.
   */
  cursor?: string | null | undefined;
}

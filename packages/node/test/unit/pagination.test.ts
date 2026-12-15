import { FileListResult } from '../../src/async/files';
import { TranscriptionListResult } from '../../src/async/stt';
import { UsageLogListResult } from '../../src/async/usage-logs';
import { VoiceListResult } from '../../src/async/voices';
import type { HttpClient } from '../../src/http/client';

// The API schema does not require `next_page_cursor`, so a missing cursor also means the last page.
describe.each([
  ['files', (page: any, http: HttpClient) => new FileListResult(page, http, undefined)],
  ['transcriptions', (page: any, http: HttpClient) => new TranscriptionListResult(page, http, {})],
  [
    'usage_logs',
    (page: any, http: HttpClient) => new UsageLogListResult(page, http, { start_time: 'a', end_time: 'b' } as any),
  ],
  ['voices', (page: any, http: HttpClient) => new VoiceListResult(page, http, undefined)],
])('a list of %s', (key, create) => {
  function setUp(firstPage: object) {
    // Two pages at most: a third request means that the iteration does not end.
    const request = jest
      .fn()
      .mockResolvedValueOnce({ status: 200, headers: {}, data: { [key]: [{ id: '2' }] } })
      .mockRejectedValue(new Error('Requested a page after the last one'));
    return { request, result: create(firstPage, { request }) };
  }

  it('ends at a first page without a cursor', async () => {
    const { request, result } = setUp({ [key]: [{ id: '1' }] });
    const items = [];
    for await (const item of result) items.push(item);
    expect(items).toHaveLength(1);
    expect(result.isPaged()).toBe(false);
    expect(result.next_page_cursor).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('ends at a later page without a cursor', async () => {
    const { request, result } = setUp({ [key]: [{ id: '1' }], next_page_cursor: 'c' });
    const items = [];
    for await (const item of result) items.push(item);
    expect(items).toHaveLength(2);
    expect(result.isPaged()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

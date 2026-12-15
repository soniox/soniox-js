import {
  InteractionToolError,
  InteractionWebhookTools,
  signWebhookToolToken,
  verifyWebhookToolToken,
} from '../../src/webhooks';

const secret = 'test-secret';
const bearer = (token: string) => `Bearer ${token}`;

describe('webhook token', () => {
  it('round trips a subject, including dots and unicode', () => {
    for (const subject of ['user_1', 'a.b.c', 'čšž ✓']) {
      expect(verifyWebhookToolToken(bearer(signWebhookToolToken(subject, secret)), secret)).toEqual({ subject });
    }
  });

  it('rejects another secret, a tampered subject, a tampered signature', () => {
    const token = signWebhookToolToken('alice', secret);
    expect(verifyWebhookToolToken(bearer(token), 'other')).toBeNull();
    const [, exp, sig] = token.split('.');
    const forged = `${Buffer.from('bob').toString('base64url')}.${exp}.${sig}`;
    expect(verifyWebhookToolToken(bearer(forged), secret)).toBeNull();
    expect(verifyWebhookToolToken(bearer(token.slice(0, -2) + 'AA'), secret)).toBeNull();
  });

  it('rejects malformed input and wrong signature length without throwing', () => {
    const token = signWebhookToolToken('alice', secret);
    for (const bad of [
      null,
      undefined,
      '',
      'Bearer',
      token,
      bearer('a.b'),
      bearer('a.b.c.d'),
      bearer(`${token}x`),
      bearer(token.slice(0, -4)),
      bearer('..'),
      bearer('YQ.x1.AAAA'),
    ]) {
      expect(verifyWebhookToolToken(bad, secret)).toBeNull();
    }
  });

  it('enforces expiry and cannot have it stripped', () => {
    const token = signWebhookToolToken('alice', secret, { expires_at: 1000 });
    expect(verifyWebhookToolToken(bearer(token), secret, 999_000)).toEqual({ subject: 'alice' });
    expect(verifyWebhookToolToken(bearer(token), secret, 1_000_000)).toBeNull();
    const [subject, , sig] = token.split('.');
    expect(verifyWebhookToolToken(bearer(`${subject}..${sig}`), secret)).toBeNull();
  });

  it('accepts the bearer scheme case-insensitively', () => {
    expect(verifyWebhookToolToken(`bearer ${signWebhookToolToken('a', secret)}`, secret)).toEqual({ subject: 'a' });
  });
});

describe('InteractionWebhookTools', () => {
  const handler = jest.fn();
  const tools = new InteractionWebhookTools(
    {
      echo: { description: 'Echo', parameters: { type: 'object' }, timeout_seconds: 5, handler },
      plain: { description: 'Plain', parameters: {}, handler: () => 'done' },
    },
    { secret }
  );
  const auth = { authorization: bearer(signWebhookToolToken('alice', secret)) };

  it('definitions() builds signed webhook tools', () => {
    const defs = tools.definitions({ base_url: 'https://api.example.com/', subject: 'alice' });
    expect(defs).toHaveLength(2);
    expect(defs[0]).toMatchObject({
      type: 'webhook',
      name: 'echo',
      url: 'https://api.example.com/webhooks/echo',
      send_session_headers: true,
      timeout_seconds: 5,
    });
    expect(defs[1]).not.toHaveProperty('timeout_seconds');
    expect(verifyWebhookToolToken(defs[0]!.headers!.Authorization, secret)).toEqual({ subject: 'alice' });
  });

  it('definitions() honours path and token_ttl_s', () => {
    const ttl = new InteractionWebhookTools(
      { echo: { description: '', parameters: {}, handler } },
      { secret, token_ttl_s: 60 }
    );
    const [def] = ttl.definitions({ base_url: 'https://x.com', subject: 'a', path: (n) => `/api/${n}` });
    expect(def!.url).toBe('https://x.com/api/echo');
    const exp = Number(def!.headers!.Authorization.split('.')[1]);
    expect(exp).toBeGreaterThan(Date.now() / 1000);
    expect(verifyWebhookToolToken(def!.headers!.Authorization, secret)).not.toBeNull();
  });

  it('handle() passes args and context, with case-insensitive headers', async () => {
    handler.mockResolvedValueOnce({ items: [1] });
    const out = await tools.handle({
      name: 'echo',
      headers: {
        Authorization: auth.authorization,
        'X-Soniox-Interaction-Id': 'int1',
        'x-soniox-client-reference-id': 'ref1',
      },
      body: { q: 1 },
    });
    expect(out).toEqual({ status: 200, body: { items: [1] } });
    expect(handler).toHaveBeenCalledWith(
      { q: 1 },
      { name: 'echo', subject: 'alice', interaction_id: 'int1', client_reference_id: 'ref1' }
    );
  });

  it('handle() maps results', async () => {
    handler.mockResolvedValueOnce(undefined);
    expect((await tools.handle({ name: 'echo', headers: auth, body: undefined })).body).toEqual({ result: 'ok' });
    expect(handler).toHaveBeenLastCalledWith({}, expect.objectContaining({ interaction_id: null }));
    expect(await tools.handle({ name: 'plain', headers: auth, body: {} })).toEqual({
      status: 200,
      body: { result: 'done' },
    });
    handler.mockResolvedValueOnce(42);
    expect((await tools.handle({ name: 'echo', headers: auth, body: {} })).body).toEqual({ result: '42' });
    handler.mockResolvedValueOnce(false);
    expect((await tools.handle({ name: 'echo', headers: auth, body: {} })).body).toEqual({ result: 'false' });
    handler.mockRejectedValueOnce(new InteractionToolError('Out of stock'));
    expect(await tools.handle({ name: 'echo', headers: auth, body: {} })).toEqual({
      status: 200,
      body: { error: 'Out of stock' },
    });
  });

  it('handle() answers 401, 404 and 500', async () => {
    expect((await tools.handle({ name: 'echo', headers: {}, body: {} })).status).toBe(401);
    expect((await tools.handle({ name: 'echo', headers: { authorization: 'Bearer x.y.z' }, body: {} })).status).toBe(
      401
    );
    expect((await tools.handle({ name: 'nope', headers: auth, body: {} })).status).toBe(404);
    expect((await tools.handle({ name: 'toString', headers: auth, body: {} })).status).toBe(404);
    handler.mockRejectedValueOnce(new Error('boom'));
    expect((await tools.handle({ name: 'echo', headers: auth, body: {} })).status).toBe(500);
    expect(handler).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: 'nope' }));
  });

  it('handle() reads web Headers and arrays', async () => {
    expect((await tools.handle({ name: 'plain', headers: new Headers(auth), body: {} })).status).toBe(200);
    expect(
      (await tools.handle({ name: 'plain', headers: { Authorization: [auth.authorization] }, body: {} })).status
    ).toBe(200);
  });

  it('uses a subject codec', async () => {
    const coded = new InteractionWebhookTools<{ id: number }>(
      { who: { description: '', parameters: {}, handler: (_a, c) => ({ id: c.subject.id }) } },
      { secret, subject_codec: { encode: (s) => String(s.id), decode: (s) => (s ? { id: Number(s) } : null) } }
    );
    const [def] = coded.definitions({ base_url: 'https://x.com', subject: { id: 7 } });
    const out = await coded.handle({ name: 'who', headers: { authorization: def!.headers!.Authorization }, body: {} });
    expect(out.body).toEqual({ id: 7 });
  });

  it('fetch() adapts a web Request', async () => {
    handler.mockResolvedValueOnce('hi');
    const res = await tools.fetch(
      new Request('https://api.example.com/webhooks/echo', { method: 'POST', headers: auth, body: '{"a":1}' })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: 'hi' });
    expect(handler).toHaveBeenLastCalledWith({ a: 1 }, expect.anything());

    const named = await tools.fetch(new Request('https://x.com/any', { method: 'POST', headers: auth }), 'plain');
    expect(await named.json()).toEqual({ result: 'done' });
    expect((await tools.fetch(new Request('https://x.com/missing', { method: 'POST', headers: auth }))).status).toBe(
      404
    );
    expect(
      (await tools.fetch(new Request('https://x.com/echo', { method: 'POST', headers: auth, body: '{bad' }))).status
    ).toBe(400);
  });

  it('requires a secret', () => {
    expect(() => new InteractionWebhookTools({}, { secret: '' })).toThrow();
    expect(() => new InteractionWebhookTools({}, { secret: [] })).toThrow();
    expect(() => new InteractionWebhookTools({}, { secret: ['new', ''] })).toThrow();
  });

  it('signs with the first of several secrets and accepts a token signed with any of them', async () => {
    const rotating = new InteractionWebhookTools(
      { plain: { description: '', parameters: {}, handler: () => 'done' } },
      {
        secret: ['new-secret', secret],
      }
    );
    const [def] = rotating.definitions({ base_url: 'https://x.com', subject: 'alice' });
    expect(verifyWebhookToolToken(def!.headers!.Authorization, 'new-secret')).toEqual({ subject: 'alice' });
    expect(verifyWebhookToolToken(def!.headers!.Authorization, secret)).toBeNull();
    // A token of an older interaction, signed with the old secret, still works.
    expect((await rotating.handle({ name: 'plain', headers: auth, body: {} })).status).toBe(200);
    const other = bearer(signWebhookToolToken('alice', 'retired'));
    expect((await rotating.handle({ name: 'plain', headers: { authorization: other }, body: {} })).status).toBe(401);
  });
});

# Browser tests of @soniox/client

The unit tests run the SDK against mocks of the Web Audio API. They cannot show what a real browser does with the
SDK's worklets, its AudioContext and its WebSocket. These tests run the built `@soniox/client` bundle in real
Chromium, Firefox and WebKit, through Playwright.

| Tier     | Server                                                            | Projects                        | Runs                            |
| -------- | ----------------------------------------------------------------- | ------------------------------- | ------------------------------- |
| Hermetic | `server/mock-omnio.ts`, a stand-in for the Interactions WebSocket | `chromium`, `firefox`, `webkit` | In CI on every push (job `E2E`) |
| Live     | The real Omnio, with a key in `SONIOX_API_KEY`                    | `live` (Chromium)               | On demand only                  |

## Run

```sh
npx playwright install --with-deps chromium firefox webkit   # once
npm run test:e2e                                             # hermetic: build, then all three browsers
npx playwright test -c e2e/playwright.config.ts --project=chromium -g "8000 Hz"   # a selection
```

Firefox and WebKit need an audio device to start an AudioContext. On a Linux machine without one, such as a CI
runner, start a PulseAudio null sink first:

```sh
pulseaudio --start --exit-idle-time=-1
pactl load-module module-null-sink sink_name=null
pactl set-default-sink null
```

The tests play tones. On a desktop, point `PULSE_SERVER` at a null sink, or they play through the speakers.

Playwright starts the mock server on port 4310 (`E2E_PORT`), and reuses one that already runs there outside CI.
Run it alone with `npx tsx e2e/server/mock-omnio.ts`, and open `http://localhost:4310/` to drive the harness page
from the browser console.

## How it works

- `page/harness.js` loads `packages/client/dist/index.mjs` and exposes `window.h`. A test calls `h.configure()`,
  then clicks `#start`, so `start()` runs inside a real user gesture, as Safari requires.
- The microphone is a tone (or, in the live tier, speech) from an `OscillatorNode` in the SDK's own AudioContext,
  returned by a replaced `getUserMedia`. A microphone from a second AudioContext measures the browser's
  MediaStream bridge more than the SDK: two contexts drift, and Firefox loses the gain of a synthetic stream that it
  resamples between them.
- The page records what the SDK connects to the speakers, through `page/recorder.worklet.js`.
- `server/mock-omnio.ts` answers a join with `interaction_ready`, records the user's audio and the client's
  messages, and sends Omnio's outputs when a test asks. Tests drive it over HTTP; its header lists the endpoints.
- `lib/signal.ts` measures pitch, level and length, so a wrong sample rate shows as a failed test: a microphone
  bug once sent 7986 samples per second instead of 16000 from an 8 kHz context.

## Known bugs

A test that shows a bug that is not fixed yet stays in the suite, marked with `test.fail()` (or `it.failing` in
Jest) and a `KNOWN BUG` comment that says what is wrong. The suite then stays green, and the test reports
"expected to fail, but passed" when someone fixes the bug, as a reminder to remove the mark.

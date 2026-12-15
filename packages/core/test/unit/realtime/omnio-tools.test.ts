import {
  omnioActTool,
  omnioFillTool,
  omnioLookTool,
  omnioShowTool,
  omnioUiTools,
} from '../../../src/realtime/index.js';

// The definitions of the four UI tools, as a backend sends them in the `tools` of an interaction. The snapshot is the
// JSON that the docs show for backends that do not use @soniox/node: change it only on purpose.
describe('Omnio UI tools', () => {
  it('are look, show, fill and act, each with the omnio_ prefix', () => {
    expect(omnioUiTools.map((tool) => tool.name)).toEqual(['omnio_look', 'omnio_show', 'omnio_fill', 'omnio_act']);
    expect([...omnioUiTools]).toEqual([omnioLookTool, omnioShowTool, omnioFillTool, omnioActTool]);
  });

  it('describes them without a platform', () => {
    const text = JSON.stringify(omnioUiTools).toLowerCase();
    for (const word of ['scroll', 'click', 'mouse', 'browser', 'keyboard']) expect(text).not.toContain(word);
  });

  it('keeps each description within the limit of the API', () => {
    for (const tool of omnioUiTools) expect(tool.description.length).toBeLessThanOrEqual(1024);
  });

  it('matches the JSON in the docs', () => {
    expect(JSON.stringify(omnioUiTools, null, 2)).toMatchSnapshot();
  });
});

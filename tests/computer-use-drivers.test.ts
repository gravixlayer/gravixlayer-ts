/**
 * Wire-shape tests for the computer-use drivers — the mapping from
 * model-native actions onto act batches, verified against a recording
 * fake display client.
 */
import { describe, expect, it } from 'vitest';
import {
  AnthropicComputerDriver,
  OpenAIComputerDriver,
  captureSize,
  type DriverDisplay,
} from '../src/index.js';

class FakeDisplay implements DriverDisplay {
  calls: Array<{ actions: Array<Record<string, unknown>>; observe?: Record<string, unknown> }> = [];
  async act(
    _runtimeId: string,
    options: { actions: Array<Record<string, unknown>>; observe?: Record<string, unknown> },
  ) {
    this.calls.push(options);
    return {
      settled: true,
      rev: 7,
      screenshot: { data: 'UE5H', format: 'png', width: 100, height: 100, scale: 1, rev: 7 },
    };
  }
}

function firstAction(d: FakeDisplay): Record<string, unknown> {
  return d.calls[d.calls.length - 1]!.actions[0]!;
}

describe('capture geometry', () => {
  it('never upscales and preserves aspect', () => {
    const size = captureSize(1920, 1080, 1280);
    expect(size.width).toBeLessThanOrEqual(1280);
    expect(Math.abs(size.width / size.height - 1920 / 1080)).toBeLessThan(0.05);
    const narrow = captureSize(1024, 768, 1280);
    expect(narrow.width).toBe(1024);
  });
});

describe('AnthropicComputerDriver', () => {
  it('tool schema geometry is the capture frame', () => {
    const d = new AnthropicComputerDriver(new FakeDisplay(), 'rt', 1920, 1080);
    expect(d.tool.type).toBe('computer_20250124');
    expect(d.tool.display_width_px).toBe(d.width);
  });

  it('click carries screenshot coordinate space', async () => {
    const display = new FakeDisplay();
    const d = new AnthropicComputerDriver(display, 'rt');
    const r = await d.execute({ action: 'left_click', coordinate: [100, 200] });
    const a = firstAction(display);
    expect(a.kind).toBe('click');
    expect(a.coordinate_space).toBe('screenshot');
    expect((a.mouse as Record<string, unknown>).x).toBe(100);
    expect(r.image).toBe('UE5H');
  });

  it('observe scales to the capture width as png', async () => {
    const display = new FakeDisplay();
    const d = new AnthropicComputerDriver(display, 'rt', 1920, 1080, 1280);
    await d.execute({ action: 'screenshot' });
    expect(display.calls[0]!.observe!.max_width).toBe(1280);
    expect(display.calls[0]!.observe!.format).toBe('png');
  });

  it('key chords split and normalize', async () => {
    const display = new FakeDisplay();
    const d = new AnthropicComputerDriver(display, 'rt');
    await d.execute({ action: 'key', text: 'ctrl+enter' });
    const chord = firstAction(display);
    expect(chord.kind).toBe('hotkey');
    expect((chord.key as Record<string, unknown>).keys).toEqual(['ctrl', 'Return']);
    await d.execute({ action: 'key', text: 'Return' });
    const single = firstAction(display);
    expect(single.kind).toBe('press');
    expect((single.key as Record<string, unknown>).key).toBe('Return');
  });

  it('drag uses start and end coordinates', async () => {
    const display = new FakeDisplay();
    const d = new AnthropicComputerDriver(display, 'rt');
    await d.execute({
      action: 'left_click_drag',
      coordinate: [300, 400],
      start_coordinate: [100, 200],
    });
    const m = firstAction(display).mouse as Record<string, unknown>;
    expect([m.x, m.y, m.to_x, m.to_y]).toEqual([100, 200, 300, 400]);
  });

  it('scroll direction signs', async () => {
    const display = new FakeDisplay();
    const d = new AnthropicComputerDriver(display, 'rt');
    await d.execute({
      action: 'scroll',
      coordinate: [1, 1],
      scroll_direction: 'up',
      scroll_amount: 2,
    });
    expect((firstAction(display).mouse as Record<string, unknown>).dy).toBe(-240);
  });

  it('unknown actions throw', async () => {
    const d = new AnthropicComputerDriver(new FakeDisplay(), 'rt');
    await expect(d.execute({ action: 'levitate' })).rejects.toThrow();
  });
});

describe('OpenAIComputerDriver', () => {
  it('tool schema is the preview contract on linux', () => {
    const d = new OpenAIComputerDriver(new FakeDisplay(), 'rt', 1920, 1080);
    expect(d.tool.type).toBe('computer_use_preview');
    expect(d.tool.environment).toBe('linux');
  });

  it('click button whitelist falls back to left', async () => {
    const display = new FakeDisplay();
    const d = new OpenAIComputerDriver(display, 'rt');
    await d.execute({ type: 'click', x: 3, y: 4, button: 'bogus' });
    expect((firstAction(display).mouse as Record<string, unknown>).button).toBe('left');
  });

  it('keypress chords emit hotkey and single keys press', async () => {
    const display = new FakeDisplay();
    const d = new OpenAIComputerDriver(display, 'rt');
    await d.execute({ type: 'keypress', keys: ['CTRL', 'L'] });
    const chord = firstAction(display);
    expect(chord.kind).toBe('hotkey');
    await d.execute({ type: 'keypress', keys: ['ENTER'] });
    const single = firstAction(display);
    expect(single.kind).toBe('press');
  });

  it('drag path endpoints', async () => {
    const display = new FakeDisplay();
    const d = new OpenAIComputerDriver(display, 'rt');
    await d.execute({
      type: 'drag',
      path: [
        { x: 1, y: 2 },
        { x: 5, y: 6 },
        { x: 9, y: 10 },
      ],
    });
    const m = firstAction(display).mouse as Record<string, unknown>;
    expect([m.x, m.y, m.to_x, m.to_y]).toEqual([1, 2, 9, 10]);
  });

  it('drag without a path throws', async () => {
    const d = new OpenAIComputerDriver(new FakeDisplay(), 'rt');
    await expect(d.execute({ type: 'drag', path: [] })).rejects.toThrow();
  });

  it('unknown types throw', async () => {
    const d = new OpenAIComputerDriver(new FakeDisplay(), 'rt');
    await expect(d.execute({ type: 'teleport' })).rejects.toThrow();
  });
});

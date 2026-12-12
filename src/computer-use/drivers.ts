/**
 * Computer-use drivers — model-native tool schemas onto the runtime
 * display surface.
 *
 * The model thinks in screenshot pixels; the platform inverse-maps them
 * (inputs carry `coordinate_space: 'screenshot'`). One agent step is one
 * `act` round trip: inputs + settle + observation.
 */

/** Minimal display-client shape the drivers consume — satisfied by the
 * SDK's display resource and the bound desktop handle. */
export interface DriverDisplay {
  act(
    runtimeId: string,
    options: {
      actions: Array<Record<string, unknown>>;
      observe?: Record<string, unknown>;
    },
  ): Promise<{ settled: boolean; rev: number; screenshot?: { data?: string } }>;
}

/** Capture geometry fixed per session — the model's coordinate frame must
 * not drift between turns. */
export const DEFAULT_CAPTURE_WIDTH = 1280;

export function captureSize(
  displayWidth: number,
  displayHeight: number,
  captureWidth: number = DEFAULT_CAPTURE_WIDTH,
): { width: number; height: number } {
  const pct = Math.max(
    1,
    Math.min(100, Math.floor((captureWidth * 100) / Math.max(1, displayWidth))),
  );
  return {
    width: Math.max(1, Math.floor((displayWidth * pct) / 100)),
    height: Math.max(1, Math.floor((displayHeight * pct) / 100)),
  };
}

function observeShot(captureWidth: number): Record<string, unknown> {
  return { format: 'png', max_width: captureWidth };
}

function inputAction(
  kind: string,
  mouse?: Record<string, unknown>,
  key?: Record<string, unknown>,
  ms?: number,
): Record<string, unknown> {
  const a: Record<string, unknown> = { kind };
  if (mouse) {
    a.mouse = mouse;
    a.coordinate_space = 'screenshot';
  }
  if (key) a.key = key;
  if (ms) a.ms = ms;
  return a;
}

function b64Image(result: { screenshot?: { data?: string } }): string | undefined {
  const data = result.screenshot?.data;
  return typeof data === 'string' && data ? data : undefined;
}

const KEY_ALIASES: Record<string, string> = {
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Page_Up',
  page_up: 'Page_Up',
  pagedown: 'Page_Down',
  page_down: 'Page_Down',
};

function keyName(text: string): string {
  return KEY_ALIASES[text.toLowerCase()] ?? text;
}

function splitChord(text: string): string[] {
  return text
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(keyName);
}

export interface DriverResult {
  settled: boolean | undefined;
  rev: number | undefined;
  /** base64 png — feeds the tool result's image block. */
  image: string | undefined;
}

/** Anthropic computer-use driver — implements the provider's computer
 * tool contract (computer_20250124 action surface). */
export class AnthropicComputerDriver {
  readonly width: number;
  readonly height: number;

  constructor(
    private readonly display: DriverDisplay,
    private readonly runtimeId: string,
    displayWidth = 1920,
    displayHeight = 1080,
    private readonly captureWidth: number = DEFAULT_CAPTURE_WIDTH,
  ) {
    const size = captureSize(displayWidth, displayHeight, captureWidth);
    this.width = size.width;
    this.height = size.height;
  }

  /** The tool schema to register with the provider — geometry is the
   * capture frame the model will actually see. */
  get tool(): Record<string, unknown> {
    return {
      type: 'computer_20250124',
      name: 'computer',
      display_width_px: this.width,
      display_height_px: this.height,
    };
  }

  /** Execute one provider action; unknown actions throw — a driver that
   * drops actions corrupts the loop's state machine. */
  async execute(input: {
    action: string;
    coordinate?: number[];
    start_coordinate?: number[];
    text?: string;
    scroll_direction?: string;
    scroll_amount?: number;
    duration?: number;
  }): Promise<DriverResult> {
    const { action } = input;
    const [x, y] = input.coordinate ?? [0, 0];
    let actions: Array<Record<string, unknown>>;
    if (action === 'screenshot' || action === 'cursor_position') {
      actions = [inputAction('wait', undefined, undefined, 1)];
    } else if (action === 'left_click' || action === 'right_click' || action === 'middle_click') {
      const button = action.replace('_click', '') as 'left' | 'right' | 'middle';
      actions = [inputAction('click', { x, y, button })];
    } else if (action === 'double_click' || action === 'triple_click') {
      actions = [
        inputAction('click', {
          x,
          y,
          button: 'left',
          click_count: action === 'double_click' ? 2 : 3,
        }),
      ];
    } else if (action === 'mouse_move') {
      actions = [inputAction('move', { x, y })];
    } else if (action === 'left_click_drag') {
      const [sx, sy] = input.start_coordinate ?? [x, y];
      actions = [inputAction('drag', { x: sx, y: sy, to_x: x, to_y: y })];
    } else if (action === 'type') {
      actions = [inputAction('type', undefined, { text: input.text ?? '' })];
    } else if (action === 'key') {
      const keys = splitChord(input.text ?? '');
      actions =
        keys.length === 1
          ? [inputAction('press', undefined, { key: keys[0] })]
          : [inputAction('hotkey', undefined, { keys })];
    } else if (action === 'scroll') {
      const amount = input.scroll_amount ?? 3;
      const direction = (input.scroll_direction ?? 'down').toLowerCase();
      const dy = direction === 'down' ? amount * 120 : direction === 'up' ? -amount * 120 : 0;
      const dx = direction === 'right' ? amount * 120 : direction === 'left' ? -amount * 120 : 0;
      actions = [inputAction('scroll', { x, y, dx, dy })];
    } else if (action === 'wait') {
      actions = [
        inputAction('wait', undefined, undefined, Math.floor((input.duration ?? 1) * 1000)),
      ];
    } else {
      throw new Error(`unsupported computer-use action '${action}'`);
    }
    const r = await this.display.act(this.runtimeId, {
      actions,
      observe: observeShot(this.captureWidth),
    });
    return { settled: r.settled, rev: r.rev, image: b64Image(r) };
  }
}

/** OpenAI computer-use driver — the computer-use-preview tool contract. */
export class OpenAIComputerDriver {
  readonly width: number;
  readonly height: number;

  constructor(
    private readonly display: DriverDisplay,
    private readonly runtimeId: string,
    displayWidth = 1920,
    displayHeight = 1080,
    private readonly captureWidth: number = DEFAULT_CAPTURE_WIDTH,
  ) {
    const size = captureSize(displayWidth, displayHeight, captureWidth);
    this.width = size.width;
    this.height = size.height;
  }

  get tool(): Record<string, unknown> {
    return {
      type: 'computer_use_preview',
      display_width: this.width,
      display_height: this.height,
      environment: 'linux',
    };
  }

  /** Execute one computer_call action object. */
  async execute(act: {
    type: string;
    x?: number;
    y?: number;
    button?: string;
    text?: string;
    keys?: string[];
    scroll_x?: number;
    scroll_y?: number;
    path?: Array<{ x: number; y: number }>;
    ms?: number;
  }): Promise<DriverResult> {
    const x = act.x ?? 0;
    const y = act.y ?? 0;
    let actions: Array<Record<string, unknown>>;
    switch (act.type) {
      case 'screenshot':
        actions = [inputAction('wait', undefined, undefined, 1)];
        break;
      case 'wait':
        actions = [inputAction('wait', undefined, undefined, act.ms ?? 1000)];
        break;
      case 'click': {
        const raw = (act.button ?? 'left').toLowerCase();
        const button = raw === 'right' || raw === 'middle' ? raw : 'left';
        actions = [inputAction('click', { x, y, button })];
        break;
      }
      case 'double_click':
        actions = [inputAction('click', { x, y, button: 'left', click_count: 2 })];
        break;
      case 'move':
        actions = [inputAction('move', { x, y })];
        break;
      case 'scroll':
        actions = [inputAction('scroll', { x, y, dx: act.scroll_x ?? 0, dy: act.scroll_y ?? 0 })];
        break;
      case 'type':
        actions = [inputAction('type', undefined, { text: act.text ?? '' })];
        break;
      case 'keypress': {
        const keys = act.keys ?? [];
        actions =
          keys.length === 1
            ? [inputAction('press', undefined, { key: keys[0] })]
            : [inputAction('hotkey', undefined, { keys })];
        break;
      }
      case 'drag': {
        const path = act.path ?? [];
        if (!path.length) throw new Error('drag action carries no path');
        const start = path[0]!;
        const end = path[path.length - 1]!;
        actions = [inputAction('drag', { x: start.x, y: start.y, to_x: end.x, to_y: end.y })];
        break;
      }
      default:
        throw new Error(`unsupported computer-use action type '${act.type}'`);
    }
    const r = await this.display.act(this.runtimeId, {
      actions,
      observe: observeShot(this.captureWidth),
    });
    return { settled: r.settled, rev: r.rev, image: b64Image(r) };
  }
}

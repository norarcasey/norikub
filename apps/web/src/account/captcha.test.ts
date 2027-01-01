import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captchaToken } from './captcha.ts';

type Options = Parameters<NonNullable<Window['turnstile']>['render']>[1];

const remove = vi.fn();
let boxes: HTMLElement[] = [];

/** Turnstile as its script leaves it, answering each render as `answer` says. */
function turnstile(answer: (options: Options) => void) {
  window.turnstile = {
    render: (box, options) => {
      boxes.push(box);
      setTimeout(() => answer(options));
      return 'widget-1';
    },
    remove,
  };
}

beforeEach(() => {
  boxes = [];
  remove.mockClear();
});
afterEach(() => {
  delete window.turnstile;
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe('captchaToken', () => {
  it('gives the token, and leaves nothing on the page', async () => {
    turnstile((o) => o.callback('token-1'));
    expect(await captchaToken('key')).toBe('token-1');
    expect(remove).toHaveBeenCalledWith('widget-1');
    expect(document.body.childElementCount).toBe(0);
  });

  it('gives null when the check fails, so the request still goes and the server decides', async () => {
    turnstile((o) => o['error-callback']());
    expect(await captchaToken('key')).toBeNull();
    expect(document.body.childElementCount).toBe(0);
  });

  it('draws inside an open dialog, which makes the rest of the page inert', async () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    let inside = false;
    turnstile((o) => {
      inside = dialog.contains(boxes[0] ?? null);
      o.callback('token-1');
    });
    await captchaToken('key');
    expect(inside).toBe(true);
  });

  it('gives null when the script is blocked, and asks for it again next time', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const waiting = captchaToken('key');
      const script = document.head.querySelector('script');
      expect(script?.src).toContain('https://challenges.cloudflare.com/');
      script?.dispatchEvent(new Event('error'));
      expect(await waiting).toBeNull();
    }
  });

  it('loads nothing without a key', async () => {
    expect(await captchaToken('')).toBeNull();
    expect(document.head.querySelector('script')).toBeNull();
  });
});

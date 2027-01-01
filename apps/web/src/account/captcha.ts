/**
 * The check that whoever asks for a sign-in email is a person (CRU-61): Cloudflare Turnstile,
 * whose token Supabase Auth checks before it sends anything. Bots had typed some 800
 * strangers' addresses into the form.
 *
 * Every site that shares CruciNora's accounts carries this file, and one key serves them all:
 * the widget's hostname, crucinora.com, covers its subdomains.
 */

/** The widget's public key. Its secret half is in Supabase's Auth settings, never in a repo. */
const SITE_KEY = '0x4AAAAAAHMGiS2FQvQKrmek';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const SCRIPT_WAIT_MS = 10_000;

interface Turnstile {
  render(
    box: HTMLElement,
    options: {
      sitekey: string;
      appearance: 'interaction-only';
      callback: (token: string) => void;
      'error-callback': () => boolean;
      'timeout-callback': () => void;
      'unsupported-callback': () => void;
    },
  ): string | undefined;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile | null> | null = null;

function load(): Promise<Turnstile | null> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile | null>((resolve) => {
    const script = document.createElement('script');
    const finish = () => {
      clearTimeout(timer);
      const turnstile = window.turnstile ?? null;
      if (turnstile === null) {
        // Blocked or offline: the next try starts again.
        loading = null;
        script.remove();
      }
      resolve(turnstile);
    };
    const timer = setTimeout(finish, SCRIPT_WAIT_MS);
    script.onload = finish;
    script.onerror = finish;
    script.src = SCRIPT;
    document.head.append(script);
  });
  return loading;
}

/**
 * A token for one request, or null when there is none to be had. Null is not a refusal: the
 * request goes without one and the server decides, so a local stack, which does not ask for
 * a token, needs no key. Most people see nothing; anyone Cloudflare doubts gets a box to tick.
 */
export async function captchaToken(
  siteKey: string = import.meta.env.PROD ? SITE_KEY : '',
): Promise<string | null> {
  if (siteKey === '') return null;
  const turnstile = await load();
  if (turnstile === null) return null;

  const box = document.createElement('div');
  // An open <dialog> is above the page and makes the rest inert, so the box goes inside it.
  const dialogs = document.querySelectorAll('dialog[open]');
  const host = dialogs[dialogs.length - 1] ?? document.body;
  Object.assign(box.style, {
    position: 'fixed',
    inset: '24px 0 auto',
    // The width of Turnstile's box, which squeezes itself into less.
    width: '300px',
    margin: '0 auto',
    zIndex: '1000',
  });
  host.append(box);

  let widget: string | undefined;
  try {
    return await new Promise<string | null>((resolve) => {
      const give = () => resolve(null);
      widget = turnstile.render(box, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        callback: resolve,
        // True says the error is dealt with, which stops Turnstile trying again for ever.
        'error-callback': () => {
          give();
          return true;
        },
        'timeout-callback': give,
        'unsupported-callback': give,
      });
      if (widget === undefined) give();
    });
  } catch {
    return null;
  } finally {
    if (widget !== undefined) turnstile.remove(widget);
    box.remove();
  }
}

/** What to tell someone the server refused for want of a token, in place of its own words. */
export const CAPTCHA_REFUSED =
  'We couldn’t check that you’re a person. Turn off any ad blocker for this page and try again.';

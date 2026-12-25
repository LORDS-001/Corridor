// A small client for Telegram's Bot API: only the calls Corridor's bot makes.
// https://core.telegram.org/bots/api

export interface Button {
  text: string;
  /** Sent back to the bot when pressed. At most 64 bytes. */
  data?: string;
  url?: string;
}

/** One message from the bot. With `photo`, the text becomes its caption. */
export interface Outgoing {
  text: string;
  buttons?: Button[][];
  photo?: Uint8Array;
}

export interface Update {
  update_id: number;
  message?: { chat: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

export class Telegram {
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor(token: string, fetcher: typeof fetch = fetch) {
    this.#base = `https://api.telegram.org/bot${token}/`;
    this.#fetch = fetcher;
  }

  async call<T>(method: string, body: Record<string, unknown> | FormData = {}): Promise<T> {
    const form = body instanceof FormData;
    const response = await this.#fetch(this.#base + method, {
      method: "POST",
      headers: form ? {} : { "content-type": "application/json" },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(70_000),
    });
    const answer = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
    };
    // The token is in the URL, so errors name the method only.
    if (!answer.ok) throw new Error(`Telegram ${method}: ${answer.description ?? response.status}`);
    return answer.result as T;
  }

  /** Sends HTML. Callers escape what they did not write. */
  async send(chat: number, out: Outgoing) {
    const markup = out.buttons && {
      inline_keyboard: out.buttons.map((row) =>
        row.map((b) =>
          b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data },
        ),
      ),
    };
    if (!out.photo) {
      return this.call("sendMessage", {
        chat_id: chat,
        text: out.text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: markup,
      });
    }
    const form = new FormData();
    form.set("chat_id", String(chat));
    form.set("caption", out.text);
    form.set("parse_mode", "HTML");
    form.set("photo", new Blob([Uint8Array.from(out.photo)], { type: "image/png" }), "qr.png");
    if (markup) form.set("reply_markup", JSON.stringify(markup));
    return this.call("sendPhoto", form);
  }

  answer = (id: string, text?: string) =>
    this.call("answerCallbackQuery", { callback_query_id: id, text });

  setCommands = (commands: { command: string; description: string }[]) =>
    this.call("setMyCommands", { commands });

  /** Long-polls for updates until `signal` aborts. Retries after network errors. */
  async *updates(signal: AbortSignal): AsyncGenerator<Update> {
    let offset = 0;
    while (!signal.aborted) {
      let batch: Update[];
      try {
        batch = await this.call<Update[]>("getUpdates", {
          offset,
          timeout: 50,
          allowed_updates: ["message", "callback_query"],
        });
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        continue;
      }
      for (const update of batch) {
        offset = update.update_id + 1;
        yield update;
      }
    }
  }
}

/** Escapes text for Telegram's HTML. */
export const html = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// What the bot remembers about each chat, in one JSON file in .corridor/.
// It holds each chat's throwaway testnet key, so it is written owner-only.
import { existsSync, readFileSync } from "node:fs";
import { writeJson } from "@corridor/cli/json-file.ts";

export interface ChatRecord {
  /** The chat's testnet wallet. Never a mainnet key. */
  secret?: string;
  /** Requests to report on, with what was last reported about each. */
  watching: Record<string, string>;
  /** The hour (UTC) to send the daily prices, if asked for. */
  daily?: number;
  /** The last day (YYYY-MM-DD) they were sent. */
  sent?: string;
}

export class Store {
  readonly #path?: string;
  readonly #chats: Record<string, ChatRecord>;

  /** Without a path, nothing is saved: for tests. */
  constructor(path?: string) {
    this.#path = path;
    this.#chats = path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  }

  get(chat: number): ChatRecord {
    return this.#chats[chat] ?? { watching: {} };
  }

  update(chat: number, edit: (record: ChatRecord) => void) {
    const record = this.get(chat);
    edit(record);
    this.#chats[chat] = record;
    if (this.#path) writeJson(this.#path, this.#chats, 0o600);
  }

  chats(): [number, ChatRecord][] {
    return Object.entries(this.#chats).map(([id, record]) => [Number(id), record]);
  }
}

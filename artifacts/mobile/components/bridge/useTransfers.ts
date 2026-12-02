/**
 * Turns raw bridge host events into transfer rows.
 *
 * The engine emits `transfer` events many times a second per file. Keeping that
 * in React state per delta would re-render the whole screen on every chunk, so
 * this reducer merges by id and lets the caller decide when to paint.
 */

import type { TransferView } from "./TransferRow";

export type TransferEvent = {
  type: string;
  id?: string;
  direction?: "in" | "out";
  name?: string;
  size?: number;
  mime?: string | null;
  bytes?: number;
  percent?: number;
  speed?: number;
  etaMs?: number | null;
  state?: string;
  error?: string | null;
  ok?: boolean;
  /** Present only on a verified incoming completion, base64 of the bytes. */
  base64?: string | null;
};

/** A completed incoming file waiting to be written to disk. */
export type IncomingPayload = {
  id: string;
  name: string;
  size: number;
  mime: string | null;
  base64: string;
};

export type TransferAction =
  | { kind: "event"; event: TransferEvent; payload?: IncomingPayload | null }
  | { kind: "drop-payload"; id: string }
  | { kind: "reset" };

export type TransferState = {
  /** Ordered newest-first so the most recent transfer is at the top. */
  rows: TransferView[];
  /** Verified incoming payloads not yet saved, keyed by transfer id. */
  payloads: Record<string, IncomingPayload>;
};

export const initialTransferState: TransferState = { rows: [], payloads: {} };

function normalize(event: TransferEvent): TransferView | null {
  const id = String(event.id ?? "");
  if (!id) return null;
  return {
    id,
    direction: event.direction === "in" ? "in" : "out",
    name: String(event.name ?? "file"),
    size: Number(event.size ?? 0),
    mime: event.mime ?? null,
    bytes: Number(event.bytes ?? 0),
    percent: Number(event.percent ?? 0),
    speed: Number(event.speed ?? 0),
    etaMs: event.etaMs ?? null,
    state: String(event.state ?? "waiting-accept"),
    error: event.error ?? null,
  };
}

export function transferReducer(state: TransferState, action: TransferAction): TransferState {
  if (action.kind === "reset") return initialTransferState;
  if (action.kind === "drop-payload") return dropPayload(state, action.id);

  const event = action.event;
  const key = event.id ? `${event.direction ?? "out"}:${event.id}` : "";

  // A verified incoming completion carries the bytes; park them so Save has
  // something to write. This is the only place payload bytes are retained.
  let payloads = state.payloads;
  if (event.type === "file-complete" && event.direction === "in" && event.ok && action.payload) {
    payloads = { ...state.payloads, [action.payload.id]: action.payload };
  }

  // Offers and progress both arrive as `transfer`-shaped data.
  if (event.type === "transfer" || event.type === "file-offer") {
    const incoming = event.type === "file-offer";
    const row = normalize(
      incoming
        ? { ...event, direction: "in", state: "waiting-accept", bytes: 0, percent: 0, speed: 0 }
        : event
    );
    if (!row) return { ...state, payloads };

    const index = state.rows.findIndex((r) => `${r.direction}:${r.id}` === key);
    if (index === -1) {
      return { rows: [row, ...state.rows], payloads };
    }
    const rows = state.rows.slice();
    // Merge rather than replace: a `transfer` event may omit fields the offer
    // already supplied, and losing the name mid-transfer would blank the row.
    rows[index] = {
      ...rows[index],
      ...row,
      name: row.name !== "file" ? row.name : rows[index].name,
      size: row.size > 0 ? row.size : rows[index].size,
      mime: row.mime ?? rows[index].mime,
    };
    return { rows, payloads };
  }

  if (event.type === "file-complete") {
    const direction = event.direction === "in" ? "in" : "out";
    const k = `${direction}:${String(event.id ?? "")}`;
    const index = state.rows.findIndex((r) => `${r.direction}:${r.id}` === k);
    if (index === -1) return { ...state, payloads };
    const rows = state.rows.slice();
    rows[index] = {
      ...rows[index],
      state: event.ok ? "done" : "failed",
      percent: 100,
      bytes: rows[index].size,
      error: event.ok ? null : rows[index].error ?? "integrity check failed",
    };
    return { rows, payloads };
  }

  return { ...state, payloads };
}

/** Drops a saved payload so its bytes stop being held in memory. */
export function dropPayload(state: TransferState, id: string): TransferState {
  if (!(id in state.payloads)) return state;
  const payloads = { ...state.payloads };
  delete payloads[id];
  return { ...state, payloads };
}

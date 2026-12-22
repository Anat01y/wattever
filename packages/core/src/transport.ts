/** A byte pipe to a supply. Every platform implements exactly this. */
export interface Transport {
  readonly label: string;
  open(handlers: TransportHandlers): Promise<void>;
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface TransportHandlers {
  onData(bytes: Uint8Array): void;
  /** The link went away without close() being called, e.g. the cable was pulled. */
  onLost(reason: string): void;
}

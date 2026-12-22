import type { ChargePlan, ChargeSettings, Transport, TransportHandlers } from '@wattever/core';

const REFUSALS: Record<string, string> = {
  wrong: 'That pairing code is not right.',
  locked: 'Too many wrong codes. Turn sharing off and on again on the computer.',
  full: 'Too many phones are connected.',
  refused: 'The computer did not allow this phone.',
};

/** Set by the desktop app when it serves this page. */
export const isRemote = document.documentElement.hasAttribute('data-remote');

/** Set when the command line serves this page, so a person can watch what an AI agent does. */
export const isAgentView = document.documentElement.dataset.remote === 'agent';

export interface AgentAction { time: number; text: string }
/** A battery charge that an agent asks for. */
export interface Proposal { id: number; settings: ChargeSettings; plan: ChargePlan; fast: boolean }
export type AgentMessage = AgentAction | { proposal: Proposal | null };

/** Talks to a supply shared by the desktop app over Wi-Fi. */
export class RemoteTransport implements Transport {
  readonly label = 'Wi-Fi';
  private socket: WebSocket | null = null;

  constructor(private readonly code: string, private readonly onMessage: (message: AgentMessage) => void = () => undefined) {}

  open(handlers: TransportHandlers): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${location.host}/ws`);
      let paired = false;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => socket.send(this.code);
      socket.onmessage = ({ data }) => {
        if (typeof data !== 'string') return handlers.onData(new Uint8Array(data as ArrayBuffer));
        if (data === 'ok') { paired = true; resolve(); }
        else if (paired) this.onMessage(JSON.parse(data) as AgentMessage);
        else if (data !== 'wait') reject(new Error(REFUSALS[data] ?? 'The computer refused the connection.'));
      };
      socket.onclose = () => {
        if (!paired) reject(new Error('Could not reach the computer. Check that sharing is on.'));
        else if (this.socket) handlers.onLost('The computer stopped sharing or the Wi-Fi dropped');
      };
      this.socket = socket;
    });
  }

  answerCharge(id: number, allow: boolean, fast: boolean): void {
    this.socket?.send(JSON.stringify({ charge: id, allow, fast }));
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('Not connected to the computer');
    this.socket.send(bytes.slice().buffer as ArrayBuffer);
  }

  async close(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}

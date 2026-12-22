import { Channel, invoke } from '@tauri-apps/api/core';
import { SharedSupply, type Dps150, type SharedSupplyOptions } from '@wattever/core';

type RemoteEvent =
  | { kind: 'asking'; id: number; address: string }
  | { kind: 'joined' | 'left'; id: number }
  | { kind: 'data'; id: number; bytes: number[] }
  | { kind: 'locked' };

export interface Sharing { url: string; code: string; phones: number; locked: boolean; asking: { id: number; address: string }[] }

export const answerPhone = (id: number, allow: boolean) => invoke('remote_answer', { id, allow });

/** Desktop side of the Wi-Fi remote: one virtual supply per paired phone. */
export async function startSharing(
  getDevice: () => Dps150 | null, options: SharedSupplyOptions, onChange: (sharing: Sharing) => void,
): Promise<() => Promise<void>> {
  const phones = new Map<number, SharedSupply>();
  let info: { url: string; code: string } | null = null;
  let asking: Sharing['asking'] = [];
  let locked = false;
  let ended = false;
  const changed = () => info && onChange({ ...info, phones: phones.size, locked, asking });

  const events = new Channel<RemoteEvent>();
  events.onmessage = (event) => {
    // Phones report leaving after the server stops. Acting on that would show sharing as still on.
    if (ended) return;
    // Whatever comes next for this phone, the question is settled.
    if (event.kind !== 'locked') asking = asking.filter(({ id }) => id !== event.id);
    if (event.kind === 'asking') asking = [...asking, { id: event.id, address: event.address }];
    else if (event.kind === 'locked') locked = true;
    else if (event.kind === 'data') return phones.get(event.id)?.receive(Uint8Array.from(event.bytes));
    else if (event.kind === 'left') {
      phones.get(event.id)?.close();
      phones.delete(event.id);
    } else {
      const device = getDevice();
      if (device?.state.status !== 'connected') return void invoke('remote_kick', { id: event.id });
      phones.set(event.id, new SharedSupply(
        device, (bytes) => void invoke('remote_send', { id: event.id, bytes: Array.from(bytes) }), options,
      ));
    }
    changed();
  };
  info = await invoke<{ url: string; code: string }>('remote_start', { events });
  changed();
  return async () => {
    ended = true;
    for (const phone of phones.values()) phone.close();
    phones.clear();
    await invoke('remote_stop');
  };
}

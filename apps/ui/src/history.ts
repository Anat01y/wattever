import { Recording, type RecordingSummary } from '@wattever/core';

type Stored = RecordingSummary & { data: ReturnType<Recording['toJSON']> };

const wrap = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let database: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  database ??= (() => {
    const request = indexedDB.open('wattever', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('summaries', { keyPath: 'id' });
      request.result.createObjectStore('recordings', { keyPath: 'id' });
    };
    return wrap(request);
  })();
  return database;
}

export async function saveRecording(name: string, recording: Recording): Promise<void> {
  const summary: RecordingSummary = {
    // randomUUID is missing on plain-HTTP pages, which is how the Wi-Fi remote is served.
    id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
    name,
    startedAt: recording.time[0]!,
    durationMs: recording.time.at(-1)! - recording.time[0]!,
    samples: recording.length,
    ampHours: recording.ampHours,
    wattHours: recording.wattHours,
  };
  const tx = (await open()).transaction(['summaries', 'recordings'], 'readwrite');
  tx.objectStore('summaries').put(summary);
  tx.objectStore('recordings').put({ ...summary, data: recording.toJSON() } satisfies Stored);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export async function listRecordings(): Promise<RecordingSummary[]> {
  const all = await wrap<RecordingSummary[]>((await open()).transaction('summaries').objectStore('summaries').getAll());
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export async function loadRecording(id: string): Promise<Recording> {
  const stored = await wrap<Stored | undefined>((await open()).transaction('recordings').objectStore('recordings').get(id));
  if (!stored) throw new Error('That recording no longer exists');
  return Recording.from(stored.data);
}

export async function deleteRecording(id: string): Promise<void> {
  const tx = (await open()).transaction(['summaries', 'recordings'], 'readwrite');
  tx.objectStore('summaries').delete(id);
  await wrap(tx.objectStore('recordings').delete(id));
}

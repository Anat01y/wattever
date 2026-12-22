import { t } from './i18n';
import { Recording, type RecordingSummary } from '@wattever/core';

type Stored = RecordingSummary & { data: ReturnType<Recording['toJSON']> };

const wrap = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

let database: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  database ??= (() => {
    const request = indexedDB.open('wattever', 2);
    request.onupgradeneeded = () => {
      for (const name of ['summaries', 'recordings', 'drafts']) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'id' });
      }
    };
    const opened = wrap(request).then((db) => {
      // The browser can close it, and a newer version of the app in another tab needs it closed.
      db.onclose = () => { database = null; };
      db.onversionchange = () => { db.close(); database = null; };
      return db;
    });
    const blocked = new Promise<never>((_, reject) => {
      request.onblocked = () => reject(new Error('Close other WattEver tabs first, then try again'));
    });
    return Promise.race([opened, blocked]);
  })();
  database.catch(() => { database = null; }); // One failure must not break every later save.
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
  await done(tx);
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
  tx.objectStore('recordings').delete(id);
  await done(tx);
}

export async function renameRecording(id: string, name: string): Promise<void> {
  const tx = (await open()).transaction(['summaries', 'recordings'], 'readwrite');
  for (const store of ['summaries', 'recordings']) {
    const item = await wrap<RecordingSummary | undefined>(tx.objectStore(store).get(id));
    if (item) tx.objectStore(store).put({ ...item, name });
  }
  await done(tx);
}

type Part = { id: string; draft: string; index: number; data: ReturnType<Recording['toJSON']> };

/**
 * Keeps an unfinished recording on disk in small parts, so a crash, a closed tab or a flat
 * battery loses seconds and not hours.
 */
export class Draft {
  private readonly id = `${Date.now()}`;
  private index = 0;
  private saved = 0;
  private queue: Promise<unknown> = Promise.resolve();

  save(recording: Recording): Promise<unknown> {
    const from = this.saved;
    const to = recording.length;
    if (to === from) return this.queue;
    this.saved = to;
    const cut = (column: number[]) => column.slice(from, to);
    const part: Part = {
      id: `${this.id}-${this.index}`, draft: this.id, index: this.index++,
      data: { time: cut(recording.time), voltage: cut(recording.voltage), current: cut(recording.current), power: cut(recording.power), ampHours: 0, wattHours: 0 },
    };
    this.queue = this.queue.then(async () => {
      const tx = (await open()).transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put(part);
      await done(tx);
    }).catch(() => undefined); // The recording itself is still in memory.
    return this.queue;
  }

  async discard(): Promise<void> {
    await this.queue;
    await removeDraft(this.id);
  }
}

async function removeDraft(draft: string): Promise<void> {
  const tx = (await open()).transaction('drafts', 'readwrite');
  const store = tx.objectStore('drafts');
  for (const part of await wrap<Part[]>(store.getAll())) if (part.draft === draft) store.delete(part.id);
  await done(tx);
}

/** Turns drafts left by a crash into saved recordings. Skips ones another open tab is writing. */
export async function recoverDrafts(): Promise<number> {
  const parts = await wrap<Part[]>((await open()).transaction('drafts').objectStore('drafts').getAll());
  let recovered = 0;
  for (const [draft, list] of Map.groupBy(parts, (part) => part.draft)) {
    list.sort((a, b) => a.index - b.index);
    const recording = new Recording();
    for (const { data } of list) {
      data.time.forEach((time, i) => recording.add({ time, voltage: data.voltage[i]!, current: data.current[i]!, power: data.power[i]! }));
    }
    if (Date.now() - (recording.time.at(-1) ?? 0) < 60_000) continue;
    if (recording.length > 1) {
      await saveRecording(`${t('Recovered')} ${new Date(recording.time[0]!).toLocaleString()}`, recording);
      recovered++;
    }
    await removeDraft(draft);
  }
  return recovered;
}

import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Recording, RecordingSummary } from '@wattever/core';
import { deleteRecording, listRecordings, loadRecording } from './history';
import { Graph } from './Graph';
import { showError, useApp } from './store';

export function download(name: string, content: string, type: string): void {
  if (isTauri()) {
    // Mac web views ignore browser downloads, so the shell shows a save dialog.
    void invoke('save_text', { name, content }).catch(showError);
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/[^\w.-]+/g, '-');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportRecording(name: string, recording: Recording, format: 'csv' | 'json'): void {
  if (format === 'csv') download(`${name}.csv`, recording.toCsv(), 'text/csv');
  else download(`${name}.json`, JSON.stringify({ name, ...recording.toJSON() }), 'application/json');
}

const duration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

export function HistoryPanel() {
  const { historyVersion } = useApp();
  const [items, setItems] = useState<RecordingSummary[] | null>(null);
  const [opened, setOpened] = useState<{ item: RecordingSummary; recording: Recording } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const reload = () => listRecordings().then(setItems, showError);
  useEffect(() => { void reload(); }, [historyVersion]);

  if (opened) {
    const { item, recording } = opened;
    return (
      <div className="history">
        <div className="toolbar">
          <button onClick={() => setOpened(null)}>Back to recordings</button>
          <button onClick={() => exportRecording(item.name, recording, 'csv')}>Export CSV</button>
          <button onClick={() => exportRecording(item.name, recording, 'json')}>Export JSON</button>
        </div>
        <h2>{item.name}</h2>
        <Graph recording={recording} tick={0} isLive={false} />
      </div>
    );
  }
  if (!items) return <p className="empty">Loading recordings…</p>;
  if (!items.length) return <p className="empty">No recordings yet. Press Record on the Control tab to capture one.</p>;
  return (
    <ul className="history">
      {items.map((item) => (
        <li key={item.id}>
          <div>
            <strong>{item.name}</strong>
            <span>{duration(item.durationMs)} · {item.samples} samples · {(item.ampHours * 1000).toFixed(1)} mAh · {item.wattHours.toFixed(3)} Wh</span>
          </div>
          <button onClick={() => loadRecording(item.id).then((recording) => setOpened({ item, recording }), showError)}>Open</button>
          {deleting === item.id
            ? <button className="danger" onClick={() => deleteRecording(item.id).then(reload, showError)}>Confirm delete</button>
            : <button onClick={() => setDeleting(item.id)}>Delete</button>}
        </li>
      ))}
    </ul>
  );
}

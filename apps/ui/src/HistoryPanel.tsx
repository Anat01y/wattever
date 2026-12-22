import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Recording, type RecordingSummary } from '@wattever/core';
import { deleteRecording, listRecordings, loadRecording, renameRecording, saveRecording } from './history';
import { charge, duration, energy } from './format';
import { Graph } from './Graph';
import { t } from './i18n';
import { XyPlot } from './XyPlot';
import { showError, useApp } from './store';

export function download(title: string, content: string, type: string): void {
  // Recording names hold a date like 12/22/2026, 10:43. Windows allows neither character in a file name.
  const name = title.replace(/[^\p{L}\p{N}._-]+/gu, '-');
  if (isTauri()) {
    // Mac web views ignore browser downloads, so the shell shows a save dialog.
    void invoke('save_text', { name, content }).catch(showError);
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportRecording(name: string, recording: Recording, format: 'csv' | 'json'): void {
  if (format === 'csv') download(`${name}.csv`, recording.toCsv(), 'text/csv');
  else download(`${name}.json`, JSON.stringify({ name, ...recording.toJSON() }), 'application/json');
}

/** Lets the user pick one text file. Resolves to null when they cancel. */
export function pickText(accept: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.oncancel = () => resolve(null);
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) resolve(null);
      else if (file.size > 100 * 1024 * 1024) reject(new Error('That file is too large'));
      else file.text().then(resolve, reject);
    };
    input.click();
  });
}

export function HistoryPanel() {
  const { historyVersion } = useApp();
  const [items, setItems] = useState<RecordingSummary[] | null>(null);
  const [opened, setOpened] = useState<{ item: RecordingSummary; recording: Recording } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [xy, setXy] = useState(false);
  const importFile = async () => {
    try {
      const text = await pickText('.json,application/json');
      if (text === null) return;
      const { name, recording } = Recording.parse(text);
      await saveRecording(name, recording);
      await reload();
    } catch (error) {
      showError(error);
    }
  };
  const reload = () => listRecordings().then(setItems, showError);
  useEffect(() => { void reload(); }, [historyVersion]);

  if (opened) {
    const { item, recording } = opened;
    return (
      <div className="history">
        <div className="toolbar">
          <button onClick={() => setOpened(null)}>{t('Back to recordings')}</button>
          <button aria-pressed={xy} onClick={() => setXy(!xy)}>{t('Current against voltage')}</button>
          <button onClick={() => exportRecording(item.name, recording, 'csv')}>{t('Export CSV')}</button>
          <button onClick={() => exportRecording(item.name, recording, 'json')}>{t('Export JSON')}</button>
        </div>
        <input className="title" aria-label={t('Recording name')} defaultValue={item.name} maxLength={100} onBlur={(e) => {
          const name = e.target.value.trim();
          if (!name) e.target.value = item.name;
          else if (name !== item.name) renameRecording(item.id, name).then(() => { setOpened({ recording, item: { ...item, name } }); return reload(); }).catch(showError);
        }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        {xy ? <XyPlot recording={recording} /> : <Graph recording={recording} tick={0} isLive={false} />}
      </div>
    );
  }
  if (!items) return <p className="empty">{t('Loading recordings…')}</p>;
  if (!items.length) return (
    <div className="empty">
      <p>{t('No recordings yet. Press Record on the Control tab to capture one.')}</p>
      <button onClick={() => void importFile()}>{t('Import a recording')}</button>
    </div>
  );
  return (
    <>
    <div className="toolbar"><button onClick={() => void importFile()}>{t('Import a recording')}</button></div>
    <ul className="history">
      {items.map((item) => (
        <li key={item.id}>
          <div>
            <strong dir="auto">{item.name}</strong>
            <span>{[duration(item.durationMs), t('Readings: {count}', { count: item.samples }), charge(item.ampHours), energy(item.wattHours)].map((part, i) => <bdi key={i}>{i ? ' · ' : ''}{part}</bdi>)}</span>
          </div>
          <button onClick={() => loadRecording(item.id).then((recording) => setOpened({ item, recording }), showError)}>{t('Open')}</button>
          {deleting === item.id
            ? <button className="danger" onClick={() => deleteRecording(item.id).then(reload, showError)}>{t('Confirm delete')}</button>
            : <button onClick={() => setDeleting(item.id)}>{t('Delete')}</button>}
        </li>
      ))}
    </ul>
    </>
  );
}

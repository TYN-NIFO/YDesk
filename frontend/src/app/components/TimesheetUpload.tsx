'use client';

import { useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Download, FileSpreadsheet } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useImportTimesheetMutation } from '@/lib/api';
import { show } from '@/lib/timesheetDays';
import { Dialog } from './ui/WorkspaceUI';

// Add many entries at once: download the Excel template, fill it in, upload it. The file is checked first and
// nothing is saved unless every row is correct.

type Report = {
  ok: boolean; dryRun: boolean; error?: string;
  counts: { rows: number; created: number; updated: number; unchanged: number };
  errors: { row: number; message: string }[];
  rows: { row: number; date: string | null; project: string; activity: string; taskRef: string; hours: number | null; action: 'create' | 'update' | 'unchanged' | null }[];
};

const ACTION = { create: 'New', update: 'Updated', unchanged: 'Same as saved' } as const;

export default function TimesheetUpload({ onClose }: { onClose: () => void }) {
  const accessToken = useSelector((state: RootState) => state.auth.accessToken);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [send, { isLoading }] = useImportTimesheetMutation();

  const downloadTemplate = async () => {
    setDownloading(true);
    try {
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      const response = await fetch(`${base}/timesheets/template`, { headers: { authorization: `Bearer ${accessToken}` }, credentials: 'include' });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not download the template');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'YDesk-timesheet-template.xlsx';
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure: any) {
      toast.error(failure?.message || 'Could not download the template');
    } finally {
      setDownloading(false);
    }
  };

  const choose = (chosen: File | null) => { setFile(chosen); setReport(null); setMessage(''); setSaved(false); };

  const run = async (dryRun: boolean) => {
    if (!file) return;
    setMessage('');
    const result: any = await send({ file, dryRun });
    // A file with wrong rows comes back as an error that still carries the list of problems.
    const body = result.data || result.error?.data;
    if (body?.counts) {
      setReport(body);
      if (!dryRun && body.ok) { setSaved(true); toast.success(`Timesheet updated: ${body.counts.created} added, ${body.counts.updated} changed`); }
    } else {
      setReport(null);
      setMessage(body?.error || 'Something went wrong. Please try again.');
    }
  };

  const nothingToSave = report?.ok && report.counts.created + report.counts.updated === 0;

  return (
    <Dialog wide title="Upload your timesheet from Excel" description="Fill in the template, upload it, and YDesk adds each row to your timesheet." onClose={onClose} busy={isLoading}>
      <ol className="mb-4 list-decimal space-y-3 pl-5 text-sm text-gray-700">
        <li>
          <div className="flex flex-wrap items-center gap-3">
            <span>Download the template. It has drop-down lists of the current projects and activities.</span>
            <button className="ui-button ui-button-secondary" onClick={downloadTemplate} disabled={downloading}><Download size={16} />{downloading ? 'Preparing…' : 'Download template'}</button>
          </div>
        </li>
        <li>Fill one row for each piece of work (date, project, activity, hours, description). Past days are fine; future days are not.</li>
        <li>
          <div className="flex flex-wrap items-center gap-3">
            <span>Choose your filled file:</span>
            <button className="ui-button ui-button-secondary" onClick={() => input.current?.click()} disabled={isLoading}><FileSpreadsheet size={16} />{file ? 'Choose another file' : 'Choose file'}</button>
            {file && <span className="break-all font-medium text-gray-900">{file.name}</span>}
            <input ref={input} type="file" accept=".xlsx" className="hidden" aria-label="Filled timesheet file" onChange={event => { choose(event.target.files?.[0] || null); event.target.value = ''; }} />
          </div>
        </li>
      </ol>

      {message && <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{message}</p>}

      {report && (
        <div className="mb-4 space-y-3" aria-live="polite">
          {saved ? (
            <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">Done. {report.counts.created} added, {report.counts.updated} changed, {report.counts.unchanged} already the same.</p>
          ) : report.ok ? (
            <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">The file looks good: {report.counts.created} to add, {report.counts.updated} to change, {report.counts.unchanged} already saved. Nothing is saved until you press Save to timesheet.</p>
          ) : (
            <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
              <p className="font-medium">Nothing was saved. Fix {report.errors.length === 1 ? 'this problem' : `these ${report.errors.length} problems`} in your file and choose it again:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{report.errors.map((item, index) => <li key={index}>Row {item.row}: {item.message}</li>)}</ul>
            </div>)}
          {report.ok && (
            <div className="max-h-64 overflow-auto rounded-md border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Project</th><th className="px-3 py-2">Activity</th><th className="px-3 py-2">Hours</th><th className="px-3 py-2">Result</th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {report.rows.map(item => (
                    <tr key={item.row}>
                      <td className="px-3 py-1.5 text-gray-500">{item.row}</td>
                      <td className="px-3 py-1.5">{item.date ? show(item.date, { day: 'numeric', month: 'short' }) : '—'}</td>
                      <td className="px-3 py-1.5">{item.project}</td>
                      <td className="px-3 py-1.5">{item.activity}{item.taskRef && <span className="ml-1 text-xs text-gray-500">({item.taskRef})</span>}</td>
                      <td className="px-3 py-1.5">{item.hours}</td>
                      <td className="px-3 py-1.5 text-gray-600">{item.action ? ACTION[item.action] : '—'}</td>
                    </tr>))}
                </tbody>
              </table>
            </div>)}
        </div>)}

      <div className="flex justify-end gap-3">
        <button className="ui-button ui-button-secondary" onClick={onClose} disabled={isLoading}>{saved ? 'Close' : 'Cancel'}</button>
        {!saved && !(report?.ok) && <button className="ui-button ui-button-primary" onClick={() => run(true)} disabled={!file || isLoading}>{isLoading ? 'Checking…' : 'Check file'}</button>}
        {!saved && report?.ok && <button className="ui-button ui-button-primary" onClick={() => run(false)} disabled={isLoading || nothingToSave}>{isLoading ? 'Saving…' : nothingToSave ? 'Nothing new to save' : 'Save to timesheet'}</button>}
      </div>
    </Dialog>
  );
}

'use client';

import { Dialog } from "./ui/WorkspaceUI";

import { useState } from 'react';
import { useCreateBulkLeavesMutation } from '@/lib/api';
import toast from 'react-hot-toast';

interface BulkLeaveUploadProps {
  onUploadComplete: () => void;
}

interface LeaveRecord {
  employeeEmail: string;
  startDate: string;
  endDate: string;
  leaveType: string;
  reason: string;
  hours?: number;
}

export default function BulkLeaveUpload({ onUploadComplete }: BulkLeaveUploadProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [uploadMethod, setUploadMethod] = useState<'csv' | 'manual'>('csv');
  const [csvData, setCsvData] = useState<string>('');
  const [manualRecords, setManualRecords] = useState<LeaveRecord[]>([
    {
      employeeEmail: '',
      startDate: '',
      endDate: '',
      leaveType: 'Planned Leave',
      reason: '',
      hours: 8
    }
  ]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  // The outcome of the last upload: how many records were created and which rows failed.
  const [outcome, setOutcome] = useState<{ created: number; failed: number } | null>(null);

  const [createBulkLeaves] = useCreateBulkLeavesMutation();

  const leaveTypes = [
    'Business Trip',
    'WFH',
    'Planned Leave',
    'Unplanned Leave',
    'OD',
    'Permission',
    'Flexi'
  ];

  const validateRecord = (record: LeaveRecord): string[] => {
    const errors: string[] = [];

    if (!record.employeeEmail) errors.push('Employee email is required');
    if (!record.startDate) errors.push('Start date is required');
    if (!record.endDate) errors.push('End date is required');
    if (!record.leaveType) errors.push('Leave type is required');
    if (!record.reason) errors.push('Reason is required');

    if (record.startDate && record.endDate) {
      const start = new Date(record.startDate);
      const end = new Date(record.endDate);
      if (start > end) errors.push('Start date cannot be after end date');
    }

    return errors;
  };

  // Each record keeps its row number in the file (the header is row 1), so problems can be reported by row.
  // A line without enough columns is kept as an empty record, so it is reported instead of silently skipped.
  const parseCSV = (csvText: string): { row: number; record: LeaveRecord; problem?: string }[] => {
    const lines = csvText.trim().split(/\r?\n/);
    const parsed: { row: number; record: LeaveRecord; problem?: string }[] = [];

    for (let i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const values = lines[i].split(',').map(v => v.trim());
      parsed.push({
        row: i + 1,
        record: {
          employeeEmail: values[0] || '',
          startDate: values[1] || '',
          endDate: values[2] || '',
          leaveType: values[3] || 'Planned Leave',
          reason: values[4] || '',
          hours: values[5] ? parseFloat(values[5]) : 8
        },
        problem: values.length < 5 ? 'Expected at least 5 columns (email, start date, end date, type, reason)' : undefined
      });
    }

    return parsed;
  };

  const handleCSVUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result as string;
        setCsvData(text);
      };
      reader.readAsText(file);
    }
  };

  const addManualRecord = () => {
    setManualRecords([...manualRecords, {
      employeeEmail: '',
      startDate: '',
      endDate: '',
      leaveType: 'Planned Leave',
      reason: '',
      hours: 8
    }]);
  };

  const removeManualRecord = (index: number) => {
    setManualRecords(manualRecords.filter((_, i) => i !== index));
  };

  const updateManualRecord = (index: number, field: keyof LeaveRecord, value: string | number) => {
    const updated = [...manualRecords];
    updated[index] = { ...updated[index], [field]: value };
    setManualRecords(updated);
  };

  const resetForm = () => {
    setCsvData('');
    setManualRecords([{
      employeeEmail: '',
      startDate: '',
      endDate: '',
      leaveType: 'Planned Leave',
      reason: '',
      hours: 8
    }]);
  };

  const closeDialog = () => {
    setIsOpen(false);
    setErrors([]);
    setOutcome(null);
  };

  const handleUpload = async () => {
    setErrors([]);
    setOutcome(null);
    setIsUploading(true);
    setUploadProgress(0);

    const rowLabel = uploadMethod === 'csv' ? 'Row' : 'Record';
    try {
      const rows = uploadMethod === 'csv'
        ? parseCSV(csvData)
        : manualRecords.map((record, index) => ({ row: index + 1, record, problem: undefined as string | undefined }));

      // A bad row does not stop the others: it is reported, and the good rows are sent.
      const failures: { row: number; text: string }[] = [];
      const valid: (LeaveRecord & { row: number })[] = [];
      rows.forEach(({ row, record, problem }) => {
        const recordErrors = problem ? [problem] : validateRecord(record);
        if (recordErrors.length > 0) failures.push({ row, text: `${rowLabel} ${row}${record.employeeEmail ? ` (${record.employeeEmail})` : ''}: ${recordErrors.join(', ')}` });
        else valid.push({ ...record, row });
      });

      let created = 0;
      if (valid.length > 0) {
        try {
          // One record per row; the server checks each row on its own (overlaps included) and answers per row.
          const result = await createBulkLeaves(valid.map(record => ({
            row: record.row,
            employeeEmail: record.employeeEmail,
            startDate: record.startDate,
            endDate: record.endDate,
            leaveType: record.leaveType,
            reason: record.reason,
            hours: record.hours || 8
          }))).unwrap();
          created = result.summary?.successful || 0;
          (result.results || []).forEach((item: any) => {
            if (!item.success) failures.push({ row: item.row, text: `${rowLabel} ${item.row} (${item.employeeEmail}): ${item.error}` });
          });
        } catch (error: any) {
          console.error('Bulk upload failed:', error);
          const reason = error?.status === 'FETCH_ERROR' || error?.status === 'TIMEOUT_ERROR'
            ? 'Could not reach the server. Check your connection and try again; nothing was saved.'
            : error?.data?.details || error?.data?.error || 'The upload failed; nothing was saved. Please try again.';
          failures.push({ row: 0, text: reason });
        }
      }

      setUploadProgress(100);
      failures.sort((a, b) => a.row - b.row);

      if (created > 0) onUploadComplete();
      if (failures.length === 0) {
        toast.success(`${created} leave record${created === 1 ? '' : 's'} created.`);
        resetForm();
        closeDialog();
      } else {
        // Keep the dialog open with the outcome, so it is clear what was saved and what to fix.
        // Uploading the same rows again is safe: rows already saved are refused as overlapping, not duplicated.
        setOutcome({ created, failed: rows.length - created });
        setErrors(failures.map(failure => failure.text));
      }
    } catch (error) {
      console.error('Upload failed:', error);
      setErrors(['Upload failed. Please try again.']);
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const downloadCSVTemplate = () => {
    const template = `Employee Email,Start Date,End Date,Leave Type,Reason,Hours
jai@theyellow.network,2024-12-17,2024-12-17,Planned Leave,For his sister's operation,8
sudharshan@theyellow.network,2024-12-23,2024-12-27,Planned Leave,Vacation,8
gg@theyellownetwork.com,2024-12-26,2024-12-27,WFH,Work from home,8
anand@theyellow.network,2024-12-30,2024-12-30,Permission,Personal work,2
rakesh@theyellow.network,2024-12-30,2024-12-30,OD,Official duty,8`;

    const blob = new Blob([template], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'leave_upload_template.csv';
    a.click();
    window.URL.revokeObjectURL(url);
  };

  return (
    <>
      <button
        onClick={() => setIsOpen(true)}
        className="ui-button ui-button-primary bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm font-medium"
      >
        Bulk Upload Leave Data
      </button>

      {isOpen && (
        <Dialog title="Import time-off records" description="Upload a CSV or enter multiple requests together." onClose={closeDialog} busy={isUploading} wide>
            <div className="mt-3">


              {/* Upload Method Selection */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Upload Method
                </label>
                <div className="flex space-x-4">
                  <label className="flex items-center min-h-[44px] cursor-pointer">
                    <input
                      type="radio"
                      value="csv"
                      checked={uploadMethod === 'csv'}
                      onChange={(e) => setUploadMethod(e.target.value as 'csv' | 'manual')}
                      className="ui-check mr-2"
                    />
                    CSV Upload
                  </label>
                  <label className="flex items-center min-h-[44px] cursor-pointer">
                    <input
                      type="radio"
                      value="manual"
                      checked={uploadMethod === 'manual'}
                      onChange={(e) => setUploadMethod(e.target.value as 'csv' | 'manual')}
                      className="ui-check mr-2"
                    />
                    Manual Entry
                  </label>
                </div>
              </div>

              {/* CSV Upload */}
              {uploadMethod === 'csv' && (
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    CSV File
                  </label>
                  <input aria-label="CSV File"
                    type="file"
                    accept=".csv"
                    onChange={handleCSVUpload}
                    className="ui-file-control block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
                  />
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={downloadCSVTemplate}
                      className="inline-flex items-center min-h-[44px] text-sm text-blue-600 hover:text-blue-800 underline"
                    >
                      Download CSV Template
                    </button>
                  </div>
                  {csvData && (
                    <div className="mt-2">
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        CSV Preview
                      </label>
                      <textarea aria-label="CSV Preview"
                        value={csvData}
                        onChange={(e) => setCsvData(e.target.value)}
                        rows={5}
                        className="ui-control w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                        placeholder="CSV data will appear here..."
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Manual Entry */}
              {uploadMethod === 'manual' && (
                <div className="mb-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Leave Records
                    </label>
                    <button
                      type="button"
                      onClick={addManualRecord}
                      className="ui-button ui-button-primary text-sm bg-green-600 text-white px-2 py-1 rounded hover:bg-green-700"
                    >
                      + Add Record
                    </button>
                  </div>

                  {manualRecords.map((record, index) => (
                    <div key={index} className="border border-gray-200 rounded-md p-3 mb-3">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Employee Email
                          </label>
                          <input aria-label="Employee Email"
                            type="email"
                            value={record.employeeEmail}
                            onChange={(e) => updateManualRecord(index, 'employeeEmail', e.target.value)}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                            placeholder="employee@company.com"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Leave Type
                          </label>
                          <select aria-label="Leave Type"
                            value={record.leaveType}
                            onChange={(e) => updateManualRecord(index, 'leaveType', e.target.value)}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                          >
                            {leaveTypes.map(type => (
                              <option key={type} value={type}>{type}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Start Date
                          </label>
                          <input aria-label="Start Date"
                            type="date"
                            value={record.startDate}
                            onChange={(e) => updateManualRecord(index, 'startDate', e.target.value)}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            End Date
                          </label>
                          <input aria-label="End Date"
                            type="date"
                            value={record.endDate}
                            onChange={(e) => updateManualRecord(index, 'endDate', e.target.value)}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Hours
                          </label>
                          <input aria-label="Hours"
                            type="number"
                            value={record.hours}
                            onChange={(e) => updateManualRecord(index, 'hours', parseFloat(e.target.value))}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                            min="0.5"
                            max="24"
                            step="0.5"
                          />
                        </div>
                        <div className="md:col-span-2">
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Reason
                          </label>
                          <input aria-label="Reason"
                            type="text"
                            value={record.reason}
                            onChange={(e) => updateManualRecord(index, 'reason', e.target.value)}
                            className="ui-control w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                            placeholder="Reason for leave"
                          />
                        </div>
                      </div>

                      {manualRecords.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeManualRecord(index)}
                          className="ui-button ui-button-secondary mt-2 text-sm text-red-600 hover:text-red-800 underline"
                        >
                          Remove Record
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Progress Bar */}
              {isUploading && (
                <div className="mb-4">
                  <div className="w-full bg-gray-200 rounded-full h-2.5">
                    <div
                      className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                      style={{ width: `${uploadProgress}%` }}
                    ></div>
                  </div>
                  <p className="text-sm text-gray-600 mt-1">
                    Uploading... {Math.round(uploadProgress)}%
                  </p>
                </div>
              )}

              {/* Error Display */}
              {outcome && (
                <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-md" role="status">
                  <p className="text-sm font-medium text-blue-900">
                    {outcome.created} created, {outcome.failed} failed.
                    {outcome.created > 0 ? ' The created records are saved; fix the rows below and upload them again.' : ' Nothing was created.'}
                  </p>
                </div>
              )}
              {errors.length > 0 && (
                <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md">
                  <h4 className="text-sm font-medium text-red-800 mb-2">{outcome ? 'Not created:' : 'Errors:'}</h4>
                  <ul className="text-sm text-red-700 space-y-1">
                    {errors.map((error, index) => (
                      <li key={index}>• {error}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={closeDialog}
                  className="ui-button ui-button-secondary px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 border border-gray-300 rounded-md hover:bg-gray-200"
                  disabled={isUploading}
                >
                  {outcome ? 'Close' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={handleUpload}
                  disabled={isUploading || (uploadMethod === 'csv' && !csvData) || (uploadMethod === 'manual' && manualRecords.some(r => !r.employeeEmail || !r.startDate || !r.endDate || !r.reason))}
                  className="ui-button ui-button-primary px-4 py-2 text-sm font-medium text-white bg-blue-600 border border-transparent rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isUploading ? 'Uploading...' : 'Upload Leave Data'}
                </button>
              </div>
            </div>
          </Dialog>
      )}
    </>
  );
}

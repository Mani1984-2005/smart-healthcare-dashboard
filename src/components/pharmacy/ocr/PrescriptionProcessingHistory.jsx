// src/components/pharmacy/ocr/PrescriptionProcessingHistory.jsx
//
// Displays paginated prescription OCR upload history with filename search,
// status filtering, workflow badges, and an audit trail drawer/panel for
// pharmacist compliance inspection.

import React from 'react';
import { WorkflowStatusBadge } from './OCRProcessingStatus.jsx';
import ConfidenceIndicator from './ConfidenceIndicator.jsx';

export default function PrescriptionProcessingHistory({
  uploads = [],
  pagination = { page: 1, totalPages: 1, total: 0 },
  selectedUploadId = null,
  statusFilter = '',
  searchQuery = '',
  isLoading = false,
  auditEntries = [],
  onSelectUpload,
  onFilterStatus,
  onSearchChange,
  onPageChange,
  onRefresh,
}) {
  return (
    <section
      aria-label="Prescription OCR processing history"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Prescription Processing History
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {pagination?.total ?? uploads.length} recorded upload(s)
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          {isLoading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search filename..."
          className="flex-1 min-w-[160px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-[#0B192C] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
        />
        <select
          aria-label="Filter by OCR status"
          value={statusFilter}
          onChange={(e) => onFilterStatus(e.target.value)}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-[#0B192C] dark:text-slate-100 focus:outline-none"
        >
          <option value="">All Statuses</option>
          <option value="ocr_complete">OCR Completed</option>
          <option value="ocr_failed">Processing Failed</option>
          <option value="uploaded">Uploaded</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Document</th>
              <th className="px-3 py-2">Source</th>
              <th className="px-3 py-2">OCR Confidence</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Uploaded</th>
              <th className="px-3 py-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {uploads.map((item) => {
              const isSelected = item.id === selectedUploadId;
              const derivedState =
                item.workflowState ||
                (item.status === 'ocr_failed'
                  ? 'processing_failed'
                  : item.status === 'ocr_complete'
                  ? 'ocr_completed'
                  : 'uploaded');

              return (
                <tr
                  key={item.id}
                  className={`transition-colors ${
                    isSelected
                      ? 'bg-[#2A7D75]/5 dark:bg-[#2A7D75]/15'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <td className="px-3 py-2.5 font-semibold text-[#0B192C] dark:text-slate-100 max-w-[200px] truncate">
                    {item.originalFilename}
                  </td>
                  <td className="px-3 py-2.5 capitalize text-slate-600 dark:text-slate-300">
                    {item.uploadSource}
                  </td>
                  <td className="px-3 py-2.5">
                    <ConfidenceIndicator percentage={item.ocrConfidence} type="ocr" compact />
                  </td>
                  <td className="px-3 py-2.5">
                    <WorkflowStatusBadge workflowState={derivedState} />
                  </td>
                  <td className="px-3 py-2.5 text-slate-500 tabular-nums whitespace-nowrap">
                    {item.createdAt ? new Date(item.createdAt).toLocaleString() : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onSelectUpload(item.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                        isSelected
                          ? 'bg-[#2A7D75] text-white'
                          : 'border border-slate-200 dark:border-slate-700 text-[#0B192C] dark:text-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {isSelected ? 'Inspecting' : 'Inspect'}
                    </button>
                  </td>
                </tr>
              );
            })}
            {uploads.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                  {isLoading ? 'Loading prescription upload history...' : 'No prescription uploads found.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {pagination?.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span className="tabular-nums">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() => onPageChange(pagination.page - 1)}
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => onPageChange(pagination.page + 1)}
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Selected Upload Audit Trail */}
      {selectedUploadId && auditEntries.length > 0 && (
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
            Compliance Audit Trail ({auditEntries.length} events)
          </h4>
          <ol className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {auditEntries.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-[11px]"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-[#0B192C] dark:text-slate-100">
                    {entry.action}
                  </span>
                  {entry.actorLabel && (
                    <span className="text-slate-500">by {entry.actorLabel}</span>
                  )}
                </div>
                <span className="text-slate-400 tabular-nums">
                  {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ''}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

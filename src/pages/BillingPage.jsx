import { useState, useMemo } from "react";
import { jsPDF } from "jspdf";
import {
  FileDown,
  Plus,
  Receipt,
  Ban,
  Edit3,
  AlertCircle,
  RefreshCw,
  X,
  Trash2,
} from "lucide-react";
import {
  PageHeader,
  StatCard,
  StatusBadge,
  SearchInput,
  ActionButton,
  EmptyState,
  ConfirmDialog,
} from "../components/ui/index";
import {
  useInvoices,
  useBillingSummary,
  useCreateInvoice,
  useUpdateInvoiceStatus,
} from "../hooks/useBilling";
import { fetchInvoiceById } from "../api/billingApi";
import PatientSelector from "../components/PatientSelector";

function fmt(n, currency = "USD") {
  const num = Number(n || 0);
  if (currency === "INR") {
    return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency || "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

const VALID_TRANSITIONS = {
  draft: ["pending", "void"],
  pending: ["paid", "partially_paid", "void"],
  partially_paid: ["paid", "void"],
  paid: ["refunded"],
  void: [],
  refunded: [],
};

const STATUS_LABELS = {
  draft: "Draft",
  pending: "Pending",
  paid: "Paid",
  partially_paid: "Partial",
  void: "Void",
  refunded: "Refunded",
};

const ITEM_TYPES = [
  { value: "consultation", label: "Consultation" },
  { value: "medicine", label: "Medicine" },
  { value: "lab_test", label: "Lab Test" },
  { value: "procedure", label: "Procedure" },
  { value: "other", label: "Other" },
];

function getErrorMessage(err, fallback) {
  if (!err) return fallback;
  if (err.status === 401) return "Session expired or unauthorized. Please sign in again.";
  if (err.status === 403) return "Access denied. You do not have permission for billing operations in this hospital.";
  return err.data?.error?.message || err.data?.message || err.message || fallback;
}

async function generateInvoicePDF(invoice) {
  let fullInvoice = invoice;
  if (!Array.isArray(invoice.lineItems) || invoice.lineItems.length === 0) {
    try {
      const detail = await fetchInvoiceById(invoice.id);
      if (detail?.id) fullInvoice = detail;
    } catch {
      // Fallback to summary fields if detail fetch fails
    }
  }

  const doc = new jsPDF();
  const curr = fullInvoice.currency || "USD";
  doc.setFontSize(18);
  doc.text("MediCare Pro — Tax Invoice", 20, 20);
  doc.setFontSize(11);
  doc.text(`Invoice #: ${fullInvoice.invoiceNumber || fullInvoice.id}`, 20, 32);
  doc.text(`Patient: ${fullInvoice.patientName || fullInvoice.patientId}`, 20, 40);
  if (fullInvoice.patientMrn) doc.text(`MRN: ${fullInvoice.patientMrn}`, 20, 48);
  doc.text(`Status: ${STATUS_LABELS[fullInvoice.status] || fullInvoice.status}`, 20, 56);
  doc.text(
    `Date: ${fullInvoice.createdAt ? new Date(fullInvoice.createdAt).toLocaleDateString() : new Date().toLocaleDateString()}`,
    20,
    64
  );

  let y = 78;
  doc.setFontSize(12);
  doc.text("Line Items", 20, y);
  y += 8;
  doc.setFontSize(10);
  const items = fullInvoice.lineItems || [];
  if (items.length === 0) {
    doc.text("No itemized breakdown available", 20, y);
    y += 8;
  } else {
    items.forEach((item, idx) => {
      doc.text(
        `${idx + 1}. [${item.itemType}] ${item.description} x${item.quantity} @ ${fmt(item.unitPrice, curr)} = ${fmt(item.amount, curr)}`,
        20,
        y
      );
      y += 7;
    });
  }

  y += 6;
  doc.text(`Subtotal: ${fmt(fullInvoice.subtotalAmount, curr)}`, 20, y);
  y += 7;
  doc.text(`Discount: ${fmt(fullInvoice.discountAmount, curr)}`, 20, y);
  y += 7;
  doc.text(`Tax: ${fmt(fullInvoice.taxAmount, curr)}`, 20, y);
  y += 8;
  doc.setFontSize(12);
  doc.text(`Total: ${fmt(fullInvoice.totalAmount, curr)}`, 20, y);
  y += 7;
  doc.setFontSize(10);
  doc.text(`Amount Paid: ${fmt(fullInvoice.amountPaid, curr)}`, 20, y);

  doc.save(`${fullInvoice.invoiceNumber || fullInvoice.id}.pdf`);
}

function CreateInvoiceModal({ onClose, onSubmit, isSubmitting, errorMsg }) {
  const [patientId, setPatientId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [taxRatePct, setTaxRatePct] = useState("0");
  const [discountAmount, setDiscountAmount] = useState("0");
  const [notes, setNotes] = useState("");
  const [lineItems, setLineItems] = useState([
    { itemType: "consultation", description: "Standard Consultation", quantity: 1, unitPrice: 50 },
  ]);

  const subtotal = useMemo(
    () =>
      lineItems.reduce(
        (sum, li) => sum + Math.max(0, Number(li.quantity || 0)) * Math.max(0, Number(li.unitPrice || 0)),
        0
      ),
    [lineItems]
  );
  const discount = Math.min(subtotal, Math.max(0, Number(discountAmount || 0)));
  const taxRate = Math.min(1, Math.max(0, Number(taxRatePct || 0) / 100));
  const tax = (subtotal - discount) * taxRate;
  const total = subtotal - discount + tax;

  const updateItem = (idx, field, val) => {
    setLineItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: val } : it)));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!patientId) return;
    onSubmit({
      patientId,
      status: "pending",
      taxRate,
      discountAmount: discount,
      ...(dueDate ? { dueDate } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      lineItems: lineItems.map((li) => ({
        itemType: li.itemType,
        description: li.description.trim() || "Clinical Charge",
        quantity: Math.max(1, Number(li.quantity || 1)),
        unitPrice: Math.max(0, Number(li.unitPrice || 0)),
      })),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Create Patient Invoice</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X size={18} />
          </button>
        </div>

        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <PatientSelector
                label="Patient"
                required
                value={patientId}
                onChange={setPatientId}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Due Date
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="aura-input w-full px-3 py-2 text-sm rounded-xl"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Line Items *
              </label>
              <button
                type="button"
                onClick={() =>
                  setLineItems((prev) => [
                    ...prev,
                    { itemType: "medicine", description: "", quantity: 1, unitPrice: 0 },
                  ])
                }
                className="text-xs font-semibold text-primary-600 hover:underline"
              >
                + Add Item
              </button>
            </div>
            <div className="space-y-2">
              {lineItems.map((item, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <select
                    value={item.itemType}
                    onChange={(e) => updateItem(idx, "itemType", e.target.value)}
                    className="col-span-3 aura-input px-2 py-2 text-xs rounded-lg"
                  >
                    {ITEM_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    placeholder="Description"
                    value={item.description}
                    onChange={(e) => updateItem(idx, "description", e.target.value)}
                    className="col-span-4 aura-input px-2.5 py-2 text-xs rounded-lg"
                  />
                  <input
                    type="number"
                    min="1"
                    required
                    value={item.quantity}
                    onChange={(e) => updateItem(idx, "quantity", e.target.value)}
                    className="col-span-2 aura-input px-2 py-2 text-xs rounded-lg"
                    aria-label="Quantity"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={item.unitPrice}
                    onChange={(e) => updateItem(idx, "unitPrice", e.target.value)}
                    className="col-span-2 aura-input px-2 py-2 text-xs rounded-lg"
                    aria-label="Unit price"
                  />
                  <button
                    type="button"
                    disabled={lineItems.length <= 1}
                    onClick={() => setLineItems((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-1 p-1.5 text-rose-500 disabled:opacity-30"
                    aria-label="Remove item"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Discount ($)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={discountAmount}
                onChange={(e) => setDiscountAmount(e.target.value)}
                className="aura-input w-full px-3 py-2 text-sm rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Tax Rate (%)
              </label>
              <input
                type="number"
                min="0"
                max="100"
                step="0.1"
                value={taxRatePct}
                onChange={(e) => setTaxRatePct(e.target.value)}
                className="aura-input w-full px-3 py-2 text-sm rounded-xl"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Notes
            </label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional clinical billing note"
              className="aura-input w-full px-3 py-2 text-sm rounded-xl"
            />
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-700 text-sm">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Estimated Total: {fmt(total)}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !patientId}
                className="aura-btn-primary px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
              >
                {isSubmitting ? "Creating..." : "Create Invoice"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function StatusUpdateModal({ invoice, onClose, onSubmit, isSubmitting }) {
  const allowedNext = VALID_TRANSITIONS[invoice.status] || [];
  const [nextStatus, setNextStatus] = useState(allowedNext[0] || "");
  const [amountPaid, setAmountPaid] = useState(String(invoice.amountPaid ?? 0));

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!nextStatus) return;
    onSubmit({
      invoiceId: invoice.id,
      data: {
        status: nextStatus,
        ...(nextStatus === "partially_paid" ? { amountPaid: Number(amountPaid || 0) } : {}),
      },
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Update Status — {invoice.invoiceNumber}
          </h3>
          <button type="button" onClick={onClose} aria-label="Close">
            <X size={18} className="text-slate-400" />
          </button>
        </div>

        {allowedNext.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
            Invoices in <strong>{STATUS_LABELS[invoice.status] || invoice.status}</strong> status are terminal and cannot be modified.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                New Status
              </label>
              <select
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value)}
                className="aura-input w-full px-3 py-2 text-sm rounded-xl"
              >
                {allowedNext.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABELS[st] || st}
                  </option>
                ))}
              </select>
            </div>
            {nextStatus === "partially_paid" && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Amount Paid
                </label>
                <input
                  type="number"
                  min="0"
                  max={invoice.totalAmount}
                  step="0.01"
                  value={amountPaid}
                  onChange={(e) => setAmountPaid(e.target.value)}
                  className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="aura-btn-primary px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
              >
                {isSubmitting ? "Saving..." : "Save Status"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function BillingPage() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState(null);
  const [voidTarget, setVoidTarget] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const queryFilters = useMemo(
    () => ({
      ...(statusFilter !== "All" ? { status: statusFilter } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
    }),
    [statusFilter, search]
  );

  const {
    data: invoices = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useInvoices(queryFilters);

  const { data: summaryData } = useBillingSummary();

  const createMutation = useCreateInvoice();
  const updateStatusMutation = useUpdateInvoiceStatus();

  const summary = useMemo(() => {
    if (summaryData) {
      return {
        count: summaryData.invoiceCount ?? invoices.length,
        totalBilled: summaryData.billed ?? 0,
        totalCollected: summaryData.collected ?? 0,
        outstanding: summaryData.outstanding ?? 0,
        currency: summaryData.currency || "USD",
      };
    }
    return {
      count: invoices.length,
      totalBilled: 0,
      totalCollected: 0,
      outstanding: 0,
      currency: "USD",
    };
  }, [summaryData, invoices.length]);

  const handleCreateSubmit = async (payload) => {
    try {
      await createMutation.mutateAsync(payload);
      setShowCreateModal(false);
      showToast("Invoice created in billing ledger.");
    } catch (err) {
      showToast(getErrorMessage(err, "Failed to create invoice."), "error");
    }
  };

  const handleStatusSubmit = async ({ invoiceId, data }) => {
    try {
      await updateStatusMutation.mutateAsync({ invoiceId, data });
      setEditingInvoice(null);
      showToast("Invoice status updated.");
    } catch (err) {
      showToast(getErrorMessage(err, "Failed to update invoice status."), "error");
    }
  };

  const handleVoidInvoice = async (invoice) => {
    if (!VALID_TRANSITIONS[invoice.status]?.includes("void")) {
      showToast(
        "Permanent invoice deletion is not supported by the backend ledger. Only draft, pending, or partial invoices can be voided.",
        "warning"
      );
      return;
    }
    try {
      await updateStatusMutation.mutateAsync({ invoiceId: invoice.id, data: { status: "void" } });
      showToast(`Invoice ${invoice.invoiceNumber} marked as void.`);
    } catch (err) {
      showToast(getErrorMessage(err, "Failed to void invoice."), "error");
    }
  };

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Billing & Revenue Ledger"
        subtitle="Generate itemized patient invoices, track settlements, and export PDF receipts"
        icon={<Receipt size={20} />}
        actions={
          <ActionButton
            icon={() => <Plus size={15} />}
            label="New Invoice"
            primary
            onClick={() => setShowCreateModal(true)}
          />
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-7">
        <StatCard label="Total Invoices" value={summary.count} icon="activity" color="primary" />
        <StatCard label="Total Billed" value={fmt(summary.totalBilled, summary.currency)} icon="trend" color="cyan" />
        <StatCard label="Collected" value={fmt(summary.totalCollected, summary.currency)} icon="check" color="emerald" />
        <StatCard label="Outstanding" value={fmt(summary.outstanding, summary.currency)} icon="clock" color="amber" />
      </div>

      {/* Filters */}
      <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by patient name or invoice number..."
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          <option value="All">All Statuses</option>
          <option value="paid">Paid</option>
          <option value="pending">Pending</option>
          <option value="partially_paid">Partial</option>
          <option value="draft">Draft</option>
          <option value="void">Void</option>
          <option value="refunded">Refunded</option>
        </select>
      </div>

      {showCreateModal && (
        <CreateInvoiceModal
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreateSubmit}
          isSubmitting={createMutation.isPending}
          errorMsg={createMutation.isError ? getErrorMessage(createMutation.error, "Failed to create invoice.") : null}
        />
      )}

      {editingInvoice && (
        <StatusUpdateModal
          invoice={editingInvoice}
          onClose={() => setEditingInvoice(null)}
          onSubmit={handleStatusSubmit}
          isSubmitting={updateStatusMutation.isPending}
        />
      )}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        title={`Void Invoice ${voidTarget?.invoiceNumber || ""}?`}
        description="Voiding marks this invoice as void in the immutable billing ledger and cannot be undone."
        confirmLabel="Void Invoice"
        isBusy={updateStatusMutation.isPending}
        onCancel={() => setVoidTarget(null)}
        onConfirm={async () => {
          const target = voidTarget;
          setVoidTarget(null);
          if (target) await handleVoidInvoice(target);
        }}
      />

      {isLoading ? (
        <div className="frost-panel rounded-2xl py-12 text-center text-slate-500 dark:text-slate-400">
          Loading billing ledger...
        </div>
      ) : isError ? (
        <div className="frost-panel rounded-2xl p-6 text-center">
          <AlertCircle size={28} className="mx-auto text-rose-500 mb-2" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Unable to load billing ledger
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
            {getErrorMessage(error, "An unexpected error occurred while loading invoices.")}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-primary-600 text-white hover:bg-primary-700"
          >
            <RefreshCw size={13} />
            Retry
          </button>
        </div>
      ) : invoices.length === 0 ? (
        <div className="frost-panel rounded-2xl">
          <EmptyState
            icon={<Receipt size={24} />}
            title="No invoices found"
            description="Create a new patient invoice to record clinical charges, tax, discounts, and generate PDF receipts."
            action={
              <ActionButton
                icon={() => <Plus size={15} />}
                label="Create First Invoice"
                primary
                onClick={() => setShowCreateModal(true)}
              />
            }
          />
        </div>
      ) : (
        <div className="frost-panel rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200/70 dark:border-slate-700/60 bg-white/55 dark:bg-slate-900/45 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3">Invoice #</th>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Paid</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-700/50">
                {invoices.map((inv) => {
                  const statusLabel = STATUS_LABELS[inv.status] || inv.status;
                  const canUpdate = (VALID_TRANSITIONS[inv.status] || []).length > 0;
                  const canVoid = VALID_TRANSITIONS[inv.status]?.includes("void");
                  return (
                    <tr
                      key={inv.id}
                      className="hover:bg-primary-50/50 dark:hover:bg-primary-500/10 transition-colors"
                    >
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-primary-600 dark:text-primary-400">
                        {inv.invoiceNumber || inv.id}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                        {inv.patientName || inv.patientId}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-900 dark:text-white tabular-nums">
                        {fmt(inv.totalAmount, inv.currency)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={statusLabel} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {fmt(inv.amountPaid, inv.currency)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canUpdate}
                            onClick={() => setEditingInvoice(inv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-primary-600 dark:text-primary-300 hover:bg-primary-50 dark:hover:bg-primary-500/15 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Edit3 size={12} />
                            Status
                          </button>
                          <button
                            type="button"
                            onClick={() => generateInvoicePDF(inv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                          >
                            <FileDown size={12} />
                            PDF
                          </button>
                          <button
                            type="button"
                            disabled={!canVoid}
                            title={
                              canVoid
                                ? "Void this invoice"
                                : "Invoice deletion is not supported; terminal invoices cannot be voided."
                            }
                            onClick={() => setVoidTarget(inv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-rose-200/70 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Ban size={12} />
                            Void
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-lift text-xs font-semibold border backdrop-blur-xl ${
            toast.type === "error"
              ? "bg-rose-50/95 border-rose-200 text-rose-800"
              : toast.type === "warning"
              ? "bg-amber-50/95 border-amber-200 text-amber-800"
              : "bg-white/95 border-primary-200 text-slate-900"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// src/pages/BillingPage.jsx
// MediCare Pro — Enterprise Billing Module redesigned in AURA MED frosted-glass style.

import { useState, useEffect, useCallback, useMemo } from "react";
import { jsPDF } from "jspdf";
import { FileDown, Plus, Receipt, Trash2, Edit3 } from "lucide-react";
import NovaInvoice from "../components/billing/NovaInvoice";
import {
  ActionButton,
  EmptyState,
  PageHeader,
  SearchInput,
  StatCard,
  StatusBadge,
} from "../components/ui";

const STORAGE_KEY = "billing_invoices";

const billingAPI = {
  async getAll() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    } catch {
      return [];
    }
  },

  async create(invoice) {
    const data = await this.getAll();
    data.unshift(invoice);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return invoice;
  },

  async update(id, patch) {
    const data = await this.getAll();
    const updated = data.map((bill) =>
      bill.billId === id ? { ...bill, ...patch } : bill
    );
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    return patch;
  },

  async remove(id) {
    const data = await this.getAll();
    const filtered = data.filter((bill) => bill.billId !== id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
    return true;
  },
};

function validateBill(bill) {
  if (!bill.patientName?.trim()) {
    throw new Error("Patient name is required");
  }
  if (Number(bill.grandTotal ?? bill.grand ?? 0) <= 0) {
    throw new Error("Invoice must have valid charges");
  }
  if (bill.paymentStatus === "Paid" && Number(bill.dueAmount ?? bill.due ?? 0) > 0) {
    throw new Error("Paid invoice cannot have due amount");
  }
}

function generateBillId() {
  const d = new Date();
  return `INV-${d.getFullYear()}${String(d.getMonth() + 1).padStart(
    2,
    "0"
  )}${String(d.getDate()).padStart(2, "0")}-${Math.floor(
    1000 + Math.random() * 9000
  )}`;
}

function computeTotals(charges, discountPct, gstPct) {
  const subtotal = Object.values(charges || {}).reduce(
    (s, v) => s + (parseFloat(v) || 0),
    0
  );
  const discount = (subtotal * (discountPct || 0)) / 100;
  const taxable = subtotal - discount;
  const gst = (taxable * (gstPct || 0)) / 100;

  return {
    subtotal,
    discount,
    taxable,
    gst,
    grand: taxable + gst,
    grandTotal: taxable + gst,
  };
}

function resolvePayment(status, grand, paidInput) {
  if (status === "Paid") return { paid: grand, due: 0, paidAmount: grand, dueAmount: 0 };
  if (status === "Refunded") return { paid: 0, due: 0, paidAmount: 0, dueAmount: 0 };

  const paid = status === "Partial" ? Number(paidInput || 0) : 0;
  const due = Math.max(0, grand - paid);

  return { paid, due, paidAmount: paid, dueAmount: due };
}

function fmt(n) {
  return "₹" + Number(n || 0).toLocaleString("en-IN");
}

function generateInvoicePDF(bill) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  doc.setFontSize(18);
  doc.text("MediCare Pro Invoice", 40, 40);
  doc.setFontSize(10);
  doc.text(`Invoice: ${bill.billId}`, 40, 62);
  doc.text(`Patient: ${bill.patientName}`, 40, 78);
  doc.text(`Status: ${bill.paymentStatus || bill.status || "Pending"}`, 40, 94);
  doc.text(`Total: ${fmt(bill.grandTotal ?? bill.grand ?? bill.total)}`, 40, 110);
  doc.save(`${bill.billId}.pdf`);
}

export default function BillingPage() {
  const [bills, setBills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [toast, setToast] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    const data = await billingAPI.getAll();
    setBills(data);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function showToast(msg, type = "success") {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3200);
  }

  async function handleSave(form) {
    try {
      const totals = computeTotals(form.charges, form.discountPct, form.gstPct);
      const payment = resolvePayment(
        form.paymentStatus || "Pending",
        totals.grand,
        form.paidAmount
      );

      const finalBill = {
        ...form,
        ...totals,
        ...payment,
        total: totals.grand,
        status: form.paymentStatus || "Pending",
      };

      validateBill(finalBill);

      if (form._mode === "edit") {
        await billingAPI.update(form.billId, {
          ...finalBill,
          updatedAt: new Date().toISOString(),
          version: (form.version || 1) + 1,
        });
        showToast("Invoice updated successfully.");
      } else {
        await billingAPI.create({
          ...finalBill,
          billId: generateBillId(),
          createdAt: new Date().toISOString(),
          version: 1,
        });
        showToast("Invoice created successfully.");
      }

      await loadData();
      setShowForm(false);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleDelete(id) {
    if (!window.confirm("Delete this invoice?")) return;
    await billingAPI.remove(id);
    await loadData();
    showToast("Invoice deleted.", "warning");
  }

  const summary = useMemo(() => {
    const totalBilled = bills.reduce(
      (sum, b) => sum + Number(b.grandTotal ?? b.grand ?? b.total ?? 0),
      0
    );
    const totalCollected = bills.reduce(
      (sum, b) => sum + Number(b.paidAmount ?? b.paid ?? (b.paymentStatus === "Paid" ? b.grandTotal ?? b.grand ?? 0 : 0)),
      0
    );
    const outstanding = Math.max(0, totalBilled - totalCollected);
    return {
      count: bills.length,
      totalBilled,
      totalCollected,
      outstanding,
    };
  }, [bills]);

  const filteredBills = useMemo(() => {
    const q = search.toLowerCase();
    return bills.filter((b) => {
      const matchSearch =
        !q ||
        b.patientName?.toLowerCase().includes(q) ||
        b.billId?.toLowerCase().includes(q);
      const status = b.paymentStatus || b.status || "Pending";
      const matchStatus = statusFilter === "All" || status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [bills, search, statusFilter]);

  if (loading) {
    return (
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 text-center text-slate-500 dark:text-slate-400">
        Loading billing ledger...
      </div>
    );
  }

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
            onClick={() => setShowForm(true)}
          />
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-7">
        <StatCard label="Total Invoices" value={summary.count} icon="activity" color="primary" />
        <StatCard label="Total Billed" value={fmt(summary.totalBilled)} icon="trend" color="cyan" />
        <StatCard label="Collected" value={fmt(summary.totalCollected)} icon="check" color="emerald" />
        <StatCard label="Outstanding" value={fmt(summary.outstanding)} icon="clock" color="amber" />
      </div>

      {/* Filters */}
      <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by patient name or invoice ID..."
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          <option value="All">All Statuses</option>
          <option value="Paid">Paid</option>
          <option value="Pending">Pending</option>
          <option value="Partial">Partial</option>
          <option value="Refunded">Refunded</option>
        </select>
      </div>

      {showForm && (
        <NovaInvoice
          onSave={handleSave}
          onClose={() => setShowForm(false)}
        />
      )}

      {/* Invoices List */}
      {filteredBills.length === 0 ? (
        <div className="frost-panel rounded-2xl">
          <EmptyState
            icon={<Receipt size={24} />}
            title="No invoices found"
            description="Create a new patient invoice to record clinical charges, GST, discounts, and generate PDF receipts."
            action={
              <ActionButton
                icon={() => <Plus size={15} />}
                label="Create First Invoice"
                primary
                onClick={() => setShowForm(true)}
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
                  <th className="px-4 py-3">Invoice ID</th>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Revision</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-700/50">
                {filteredBills.map((b) => {
                  const status = b.paymentStatus || b.status || "Pending";
                  return (
                    <tr
                      key={b.billId}
                      className="hover:bg-primary-50/50 dark:hover:bg-primary-500/10 transition-colors"
                    >
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-primary-600 dark:text-primary-400">
                        {b.billId}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                        {b.patientName}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-900 dark:text-white tabular-nums">
                        {fmt(b.grandTotal ?? b.grand ?? b.total)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={status} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                        v{b.version || 1}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSave({ ...b, _mode: "edit" })}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-primary-600 dark:text-primary-300 hover:bg-primary-50 dark:hover:bg-primary-500/15 transition-colors"
                          >
                            <Edit3 size={12} />
                            Update
                          </button>
                          <button
                            type="button"
                            onClick={() => generateInvoicePDF(b)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                          >
                            <FileDown size={12} />
                            PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(b.billId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white/80 dark:bg-slate-800 border border-rose-200/70 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors"
                          >
                            <Trash2 size={12} />
                            Delete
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
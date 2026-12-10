// src/components/geo/FacilityCategoryFilter.jsx
//
// Accessible category filter controls for healthcare facilities with live
// tabular counts per category.

import React from 'react';
import { GEO_CATEGORIES } from '../../api/geoIntelligence.js';

export default function FacilityCategoryFilter({
  selectedCategory = 'all',
  onSelectCategory,
  countsByCategory = {},
  totalCount = 0,
}) {
  return (
    <div
      role="group"
      aria-label="Filter healthcare facilities by category"
      className="flex flex-wrap items-center gap-1.5"
    >
      {GEO_CATEGORIES.map((cat) => {
        const active = selectedCategory === cat.id;
        const count =
          cat.id === 'all'
            ? totalCount
            : countsByCategory?.[cat.id] ?? 0;

        return (
          <button
            key={cat.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectCategory(cat.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2A7D75] ${
              active
                ? 'bg-[#2A7D75] text-white shadow-sm'
                : 'bg-slate-100/90 dark:bg-slate-800/80 text-[#0B192C] dark:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-slate-700'
            }`}
          >
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: active ? '#FFFFFF' : cat.color }}
            />
            <span>{cat.label}</span>
            <span
              className={`font-mono tabular-nums text-[11px] ${
                active ? 'text-white/90' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

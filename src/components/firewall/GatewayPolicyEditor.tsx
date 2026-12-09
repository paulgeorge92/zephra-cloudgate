'use client';

import { useEffect, useState, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from '@/lib/toast';
import AppLayout from '@/components/layout/AppLayout';
import { getFirewallCategories, getGatewayLists, createFirewallPolicy, getGatewayUiOptions, getDlpFileTypes, updateFirewallPolicy, cloneFirewallPolicy } from '@/lib/api';
import type { CreateFirewallPolicyData, FirewallPolicy, FirewallPolicyChanges, FirewallContentCategory, ReusableList } from '@shared/types';
import { getSelectors, getOperatorsForField, getActionsForLayer, getListTypeForField, stringifyWirefilter, loadWirefilterBlocks, OPERATORS } from '@/lib/wirefilter.util';
import type { WirefilterBlock, WirefilterCondition, FirewallField } from '@/lib/wirefilter.util';
import { ChevronLeft, Shield, Activity, Globe, Plus, Trash2, Info, Lock, ArrowRight, AlertTriangle, X, Users, ChevronDown, CheckSquare, Square } from 'lucide-react';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectPortal, } from '@/components/ui/select';
import { Modal } from '@/components/ui/Modal';

// ─────────────────────────────────────────────────────────────────────────────
// CategoryPicker — for Content Categories (grouped by `class`)
// and Security Categories (filtered to "Security threats" subcategories)
// ─────────────────────────────────────────────────────────────────────────────
function CategoryPicker({ categories, selectedIds, onToggle, grouped = false, placeholder = 'Select categories...' }: { categories: FirewallContentCategory[]; selectedIds: string[]; onToggle: (id: string) => void; grouped?: boolean; placeholder?: string; }) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Collect all selectable categories (including subcategories) for badge display
  const allItems = useMemo(() => {
    const found: FirewallContentCategory[] = [];
    const traverse = (list: FirewallContentCategory[]) => {
      list.forEach(c => {
        found.push(c);
        if (c.subcategories) traverse(c.subcategories);
      });
    };
    traverse(categories);
    return found;
  }, [categories]);

  const selectedCats = useMemo(
    () => allItems.filter(c => selectedIds.includes(c.id.toString())),
    [allItems, selectedIds]
  );

  // Group top-level categories by their `class` field
  const groupedCategories = useMemo(() => {
    if (!grouped) return null;
    const groups: Record<string, FirewallContentCategory[]> = {};
    categories.forEach(c => {
      const key = c.class || 'Other';
      if (!groups[key]) groups[key] = [];
      groups[key].push(c);
    });
    return groups;
  }, [categories, grouped]);

  const renderItems = (items: FirewallContentCategory[], depth = 0) =>
    items.map(cat => (
      <div key={cat.id}>
        <div
          onClick={(e) => { e.stopPropagation(); onToggle(cat.id.toString()); }}
          className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors group ${selectedIds.includes(cat.id.toString()) ? 'bg-white/10' : 'hover:bg-white/5'}`}
          style={{ paddingLeft: `${16 + depth * 20}px` }}
        >
          <div className={`shrink-0 ${selectedIds.includes(cat.id.toString()) ? 'text-blue-500' : 'text-slate-600'}`}>
            {selectedIds.includes(cat.id.toString()) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
          </div>
          <span className={`text-sm ${selectedIds.includes(cat.id.toString()) ? 'text-white font-semibold' : 'text-slate-400 group-hover:text-slate-200'}`}>
            {cat.name}
          </span>
        </div>
        {cat.subcategories && renderItems(cat.subcategories, depth + 1)}
      </div>
    ));

  return (
    <div className="relative" ref={containerRef}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        className={`input-glass min-h-[44px] flex flex-wrap items-center gap-1.5 p-1.5 cursor-pointer relative pr-10 ${isOpen ? 'ring-1 ring-[#f38020]' : ''}`}
      >
        {selectedCats.length === 0 ? (
          <span className="text-slate-500 text-xs pl-2">{placeholder}</span>
        ) : (
          selectedCats.map(cat => (
            <div key={cat.id} className="flex items-center gap-1 bg-white/10 text-white px-2 py-1 rounded-full text-[11px] font-bold border border-white/5 hover:bg-white/20 transition-colors">
              {cat.name}
              <X
                className="w-3 h-3 cursor-pointer hover:text-red-400 shrink-0"
                onClick={(e) => { e.stopPropagation(); onToggle(cat.id.toString()); }}
              />
            </div>
          ))
        )}
        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2 text-slate-500">
          {selectedIds.length > 0 && (
            <X
              className="w-4 h-4 hover:text-white"
              onClick={(e) => { e.stopPropagation(); selectedIds.forEach(id => onToggle(id)); }}
            />
          )}
          <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {isOpen && (
        <div className="absolute z-[999] w-full mt-2 bg-black border border-white/10 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
          <div className="max-h-[360px] overflow-y-auto custom-scrollbar pb-2">
            {grouped && groupedCategories
              ? Object.entries(groupedCategories).sort(([a], [b]) => a.localeCompare(b)).map(([groupName, items]) => (
                <div key={groupName}>
                  <div className="px-4 py-2 border-b border-t border-white/5 bg-white/5 text-[10px] font-black text-slate-500 uppercase tracking-widest sticky top-0 z-10">
                    {groupName}
                  </div>
                  {renderItems(items, 0)}
                </div>
              ))
              : renderItems(categories)
            }
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GenericMultiPicker — for static string[] values (Protocol, HTTP Method, etc.)
// ─────────────────────────────────────────────────────────────────────────────
function GenericMultiPicker({
  options,
  selectedIds,
  onToggle,
  placeholder = 'Select options...'
}: {
  options: string[];
  selectedIds: string[];
  onToggle: (val: string) => void;
  placeholder?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedOptions = options.filter(p => selectedIds.includes(p));

  return (
    <div className="relative" ref={containerRef}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        className={`input-glass min-h-[44px] flex flex-wrap items-center gap-1.5 p-1.5 cursor-pointer relative pr-10 ${isOpen ? 'ring-1 ring-[#f38020]' : ''}`}
      >
        {selectedOptions.length === 0 ? (
          <span className="text-slate-500 text-xs pl-2">{placeholder}</span>
        ) : (
          selectedOptions.map(opt => (
            <div key={opt} className="flex items-center gap-1 bg-white/10 text-white px-2 py-1 rounded-full text-[11px] font-bold border border-white/5 hover:bg-white/20 transition-colors">
              {opt}
              <X className="w-3 h-3 cursor-pointer hover:text-red-400 shrink-0"
                onClick={(e) => { e.stopPropagation(); onToggle(opt); }}
              />
            </div>
          ))
        )}
        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2 text-slate-500">
          {selectedIds.length > 0 && (
            <X className="w-4 h-4 hover:text-white"
              onClick={(e) => { e.stopPropagation(); selectedIds.forEach(id => onToggle(id)); }}
            />
          )}
          <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {isOpen && (
        <div className="absolute z-[999] w-full mt-2 bg-black border border-white/10 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
          <div className="px-4 py-2 border-b border-white/5 bg-white/5 text-[10px] font-black text-slate-500 uppercase tracking-widest">
            Make selection
          </div>
          <div className="max-h-[300px] overflow-y-auto custom-scrollbar pb-2">
            {options.map(opt => (
              <div key={opt} onClick={(e) => { e.stopPropagation(); onToggle(opt); }}
                className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors group ${selectedIds.includes(opt) ? 'bg-white/10' : 'hover:bg-white/5'}`}
              >
                <div className={`shrink-0 ${selectedIds.includes(opt) ? 'text-blue-500' : 'text-slate-600'}`}>
                  {selectedIds.includes(opt) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                </div>
                <span className={`text-sm ${selectedIds.includes(opt) ? 'text-white font-semibold' : 'text-slate-400 group-hover:text-slate-200'}`}>
                  {opt}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// KeyValueMultiPicker — for {value, label}[] options (HTTP Response codes)
// ─────────────────────────────────────────────────────────────────────────────
function KeyValueMultiPicker({
  options,
  selectedIds,
  onToggle,
  placeholder = 'Select options...'
}: {
  options: { value: string; label: string }[];
  selectedIds: string[];
  onToggle: (val: string) => void;
  placeholder?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedOptions = options.filter(p => selectedIds.includes(p.value));

  return (
    <div className="relative" ref={containerRef}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        className={`input-glass min-h-[44px] flex flex-wrap items-center gap-1.5 p-1.5 cursor-pointer relative pr-10 ${isOpen ? 'ring-1 ring-[#f38020]' : ''}`}
      >
        {selectedOptions.length === 0 ? (
          <span className="text-slate-500 text-xs pl-2">{placeholder}</span>
        ) : (
          selectedOptions.map(opt => (
            <div key={opt.value} className="flex items-center gap-1 bg-white/10 text-white px-2 py-1 rounded-full text-[11px] font-bold border border-white/5 hover:bg-white/20 transition-colors">
              <span className="max-w-[120px] truncate">{opt.label}</span>
              <X
                className="w-3 h-3 cursor-pointer hover:text-red-400 shrink-0"
                onClick={(e) => { e.stopPropagation(); onToggle(opt.value); }}
              />
            </div>
          ))
        )}
        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2 text-slate-500">
          {selectedIds.length > 0 && (
            <X className="w-4 h-4 hover:text-white"
              onClick={(e) => { e.stopPropagation(); selectedIds.forEach(id => onToggle(id)); }}
            />
          )}
          <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {isOpen && (
        <div className="absolute z-[999] w-full mt-2 bg-black border border-white/10 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
          <div className="px-4 py-2 border-b border-white/5 bg-white/5 text-[10px] font-black text-slate-500 uppercase tracking-widest">
            Make selection
          </div>
          <div className="max-h-[300px] overflow-y-auto custom-scrollbar pb-2">
            {options.map(opt => (
              <div key={opt.value} onClick={(e) => { e.stopPropagation(); onToggle(opt.value); }}
                className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors group ${selectedIds.includes(opt.value) ? 'bg-white/10' : 'hover:bg-white/5'}`}
              >
                <div className={`shrink-0 ${selectedIds.includes(opt.value) ? 'text-blue-500' : 'text-slate-600'}`}>
                  {selectedIds.includes(opt.value) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                </div>
                <span className={`text-sm ${selectedIds.includes(opt.value) ? 'text-white font-semibold' : 'text-slate-400 group-hover:text-slate-200'}`}>
                  {opt.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GroupedFilePicker — for DLP file types grouped by `category`
// ─────────────────────────────────────────────────────────────────────────────
function GroupedFilePicker({
  fileTypes,
  selectedIds,
  onToggle
}: {
  fileTypes: Record<string, { name: string; category: string; type: string }>;
  selectedIds: string[];
  onToggle: (val: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const optionsArray = Object.entries(fileTypes).map(([ext, data]) => ({ ext, ...data }));
  const grouped = optionsArray.reduce((acc, curr) => {
    if (!acc[curr.category]) acc[curr.category] = [];
    acc[curr.category].push(curr);
    return acc;
  }, {} as Record<string, typeof optionsArray>);

  const selectedOptions = optionsArray.filter(f => selectedIds.includes(f.ext));

  return (
    <div className="relative" ref={containerRef}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        className={`input-glass min-h-[44px] flex flex-wrap items-center gap-1.5 p-1.5 cursor-pointer relative pr-10 ${isOpen ? 'ring-1 ring-[#f38020]' : ''}`}
      >
        {selectedOptions.length === 0 ? (
          <span className="text-slate-500 text-xs pl-2">Select file types...</span>
        ) : (
          selectedOptions.map(opt => (
            <div key={opt.ext} className="flex items-center gap-1 bg-white/10 text-white px-2 py-1 rounded-full text-[11px] font-bold border border-white/5 hover:bg-white/20 transition-colors">
              <span className="max-w-[120px] truncate">{opt.name || opt.ext}</span>
              <X className="w-3 h-3 cursor-pointer hover:text-red-400 shrink-0" onClick={(e) => { e.stopPropagation(); onToggle(opt.ext); }} />
            </div>
          ))
        )}
        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2 text-slate-500">
          {selectedIds.length > 0 && (
            <X className="w-4 h-4 hover:text-white" onClick={(e) => { e.stopPropagation(); selectedIds.forEach(id => onToggle(id)); }} />
          )}
          <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {isOpen && (
        <div className="absolute z-[999] w-full mt-2 bg-black border border-white/10 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
          <div className="max-h-[400px] overflow-y-auto custom-scrollbar pb-2">
            {Object.keys(grouped).sort().map(category => (
              <div key={category} className="mb-2">
                <div className="px-4 py-2 border-b border-t border-white/5 bg-white/5 text-[10px] font-black text-slate-500 uppercase tracking-widest sticky top-0 z-10">
                  {category}
                </div>
                {grouped[category].map(opt => (
                  <div key={opt.ext} onClick={(e) => { e.stopPropagation(); onToggle(opt.ext); }}
                    className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors group ${selectedIds.includes(opt.ext) ? 'bg-white/10' : 'hover:bg-white/5'}`}
                  >
                    <div className={`shrink-0 ${selectedIds.includes(opt.ext) ? 'text-blue-500' : 'text-slate-600'}`}>
                      {selectedIds.includes(opt.ext) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                    </div>
                    <div>
                      <span className={`block text-sm ${selectedIds.includes(opt.ext) ? 'text-white font-semibold' : 'text-slate-400 group-hover:text-slate-200'}`}>
                        {opt.name || opt.ext}
                      </span>
                      <span className="block text-[10px] text-slate-500 uppercase tracking-wider">{opt.ext}</span>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ValueInput — central dispatcher for the value column in a condition row
// ─────────────────────────────────────────────────────────────────────────────
function ValueInput({
  fieldDef,
  operator,
  value: currentValue,
  label,
  onChange,
  onToggle,
  lists,
  categories,
  httpResponses,
  dlpFileTypes,
}: {
  fieldDef: FirewallField;
  operator: string;
  value: WirefilterCondition['value'];
  label: string;
  onChange: (val: string) => void;
  onToggle: (val: string) => void;
  lists: ReusableList[];
  categories: FirewallContentCategory[];
  httpResponses: { label: string; value: string }[];
  dlpFileTypes: Record<string, { name: string; category: string; type: string }>;
}) {
  const isMulti = operator === 'in' || operator === 'not in';
  const isListOp = operator === 'in list' || operator === 'not in list';
  const value = typeof currentValue === 'string' ? currentValue : '';
  const selectedIds = Array.isArray(currentValue) ? currentValue : [];

  // ── List-based operators ──────────────────────────────────────────────────
  if (isListOp) {
    return (
      <Select value={value} onValueChange={(val: string | null) => onChange(val ?? '')}>
        <SelectTrigger aria-label={label} className="w-full h-11 bg-black/40 border-white/5 text-blue-400">
          {lists.find(l => l.id === value)?.name || value || 'Select list...'}
        </SelectTrigger>
        <SelectPortal>
          <SelectContent>
            {lists
              .filter(l => {
                const listType = getListTypeForField(fieldDef.wf_string);
                return !listType || l.type === listType;
              })
              .map(l => (
                <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
              ))}
          </SelectContent>
        </SelectPortal>
      </Select>
    );
  }

  // ── Security Categories ───────────────────────────────────────────────────
  if (fieldDef.ui_string === 'Security Categories') {
    return (
      <CategoryPicker
        categories={categories.filter(c => c.class === 'Security threats')}
        selectedIds={selectedIds}
        onToggle={onToggle}
        placeholder="Select security categories..."
      />
    );
  }

  // ── Content Categories (grouped by class) ─────────────────────────────────
  if (fieldDef.ui_string === 'Content Categories') {
    return (
      <CategoryPicker
        categories={categories}
        selectedIds={selectedIds}
        onToggle={onToggle}
        grouped={true}
        placeholder="Select content categories..."
      />
    );
  }

  // ── HTTP Response codes ───────────────────────────────────────────────────
  if (fieldDef.ui_string === 'HTTP Response') {
    if (httpResponses.length > 0) {
      if (isMulti) {
        return (
          <KeyValueMultiPicker
            options={httpResponses}
            selectedIds={selectedIds}
            onToggle={onToggle}
            placeholder="Select HTTP responses..."
          />
        );
      }
      // Single select (==, !=)
      const selectedLabel = httpResponses.find(r => r.value === value)?.label;
      return (
        <Select value={value} onValueChange={(val: string | null) => onChange(val ?? '')}>
          <SelectTrigger aria-label={label} className="w-full h-11 bg-black/40 border-white/5 text-slate-200">
            {selectedLabel || value || 'Select HTTP response...'}
          </SelectTrigger>
          <SelectPortal>
            <SelectContent>
              {httpResponses.map(r => (
                <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
              ))}
            </SelectContent>
          </SelectPortal>
        </Select>
      );
    }
  }

  // ── Upload / Download File Types (DLP) ────────────────────────────────────
  if (fieldDef.ui_string === 'Upload File Types' || fieldDef.ui_string === 'Download File Types') {
    if (Object.keys(dlpFileTypes).length > 0) {
      if (isMulti) {
        return (
          <GroupedFilePicker
            fileTypes={dlpFileTypes}
            selectedIds={selectedIds}
            onToggle={onToggle}
          />
        );
      }
      // Single select (==, !=) — flat select from file type names
      const optionsArray = Object.entries(dlpFileTypes).map(([ext, d]) => ({ ext, ...d }));
      return (
        <Select value={value} onValueChange={(val: string | null) => onChange(val ?? '')}>
          <SelectTrigger aria-label={label} className="w-full h-11 bg-black/40 border-white/5 text-slate-200">
            {optionsArray.find(o => o.ext === value)?.name || value || 'Select file type...'}
          </SelectTrigger>
          <SelectPortal>
            <SelectContent>
              {optionsArray.map(o => (
                <SelectItem key={o.ext} value={o.ext}>{o.name || o.ext}</SelectItem>
              ))}
            </SelectContent>
          </SelectPortal>
        </Select>
      );
    }
  }

  // ── Static `values` array (Protocol, HTTP Method, Detected Protocol, etc.) ─
  if (fieldDef.values && fieldDef.values.length > 0) {
    if (isMulti) {
      return (
        <GenericMultiPicker
          options={fieldDef.values}
          selectedIds={selectedIds}
          onToggle={onToggle}
          placeholder={`Select ${fieldDef.ui_string.toLowerCase()}...`}
        />
      );
    }
    // Single / dropdown
    return (
      <Select value={value} onValueChange={(val: string | null) => onChange(val ?? '')}>
        <SelectTrigger aria-label={label} className="w-full h-11 bg-black/40 border-white/5 text-slate-200">
          {value || `Select ${fieldDef.ui_string.toLowerCase()}...`}
        </SelectTrigger>
        <SelectPortal>
          <SelectContent>
            {fieldDef.values.map(v => (
              <SelectItem key={v} value={v}>{v}</SelectItem>
            ))}
          </SelectContent>
        </SelectPortal>
      </Select>
    );
  }

  // ── Default: free text input ──────────────────────────────────────────────
  return (
    <input
      type="text"
      aria-label={label}
      value={Array.isArray(currentValue) ? selectedIds.map(item => /[",\\\s]/.test(item) ? JSON.stringify(item) : item).join(', ') : value}
      onChange={(e) => onChange(e.target.value)}
      className="input-glass w-full h-11"
      placeholder={isMulti ? 'Value 1, Value 2' : 'Enter value...'}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Page Component
// ─────────────────────────────────────────────────────────────────────────────
type ExpressionDraft = { advanced: boolean; raw?: string; edited?: boolean };
type ExpressionSection = 'traffic' | 'identity';
type SelectorMetadata = Pick<Parameters<typeof ValueInput>[0], 'lists' | 'categories' | 'httpResponses' | 'dlpFileTypes'>;

function ExpressionSectionEditor({ section, fields, blocks, draft, metadata, onBlocksChange, onDraftChange, savedRule }: {
  section: ExpressionSection;
  fields: FirewallField[];
  blocks: WirefilterBlock[];
  draft: ExpressionDraft;
  metadata: SelectorMetadata;
  onBlocksChange: (blocks: WirefilterBlock[]) => void;
  onDraftChange: (draft: ExpressionDraft) => void;
  savedRule?: boolean;
}) {
  const name = section === 'traffic' ? 'Traffic' : 'Identity';

  function newCondition(field = fields[0]?.wf_string ?? ''): WirefilterCondition {
    return { field, operator: getOperatorsForField(field)[0]?.ui_string ?? '', value: '' };
  }

  function update(blockIndex: number, rowIndex: number, next: WirefilterCondition) {
    onBlocksChange(blocks.map((block, index) => index === blockIndex
      ? { conditions: block.conditions.map((condition, row) => row === rowIndex ? next : condition) } : block));
  }

  function remove(blockIndex: number, rowIndex: number) {
    onBlocksChange(blocks.flatMap((block, index) => {
      if (index !== blockIndex) return [block];
      const conditions = block.conditions.filter((_, row) => row !== rowIndex);
      return conditions.length ? [{ conditions }] : [];
    }));
  }

  function toggleEditor() {
    if (savedRule && draft.advanced) {
      const loaded = loadWirefilterBlocks(draft.raw ?? '', fields);
      if (!loaded) {
        toast.error('This expression requires advanced Wirefilter to preserve its logic.');
        return;
      }
      if (draft.edited) onBlocksChange(loaded);
      onDraftChange({ ...draft, advanced: false });
      return;
    }
    if (savedRule) {
      try { onDraftChange({ ...draft, advanced: true, raw: stringifyWirefilter(blocks) }); }
      catch { toast.error('Complete the visual conditions before switching editors.'); }
      return;
    }
    if (draft.advanced || draft.edited) {
      onDraftChange({ ...draft, advanced: !draft.advanced });
      return;
    }
    let raw: string;
    try { raw = stringifyWirefilter(blocks); } catch { raw = ''; }
    onDraftChange({ advanced: true, raw });
  }

  return (
    <section className="space-y-4" aria-label={name + ' conditions'}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-2">
        <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
          {section === 'identity' && <Users className="size-4 text-blue-400" />}
          {name} matches
        </h4>
        <button type="button" className="btn-ghost text-xs" aria-label={draft.advanced ? 'Use visual ' + section + ' builder' : 'Use advanced ' + section + ' Wirefilter'}
          onClick={toggleEditor}>{draft.advanced ? 'Use visual builder' : 'Advanced Wirefilter'}</button>
      </div>
      {draft.advanced ? (
        <label className="glass-panel block space-y-2 p-5 text-sm text-slate-300">
          {name} Wirefilter expression
          <textarea aria-label={name + ' Wirefilter expression'} className="input-glass block min-h-28 w-full resize-y font-mono text-sm" rows={4} spellCheck={false}
            value={draft.raw ?? ''} onChange={event => onDraftChange({ advanced: true, raw: event.target.value, edited: true })} />
        </label>
      ) : (
        <>
          {blocks.map((block, blockIndex) => (
            <div key={blockIndex} className="space-y-4">
              {blockIndex > 0 && <div className="text-center text-xs font-semibold text-blue-400">OR</div>}
              <div className="glass-panel space-y-4 border-white/10 p-3 sm:p-5 md:p-6">
                {block.conditions.map((condition, rowIndex) => {
                  const field = fields.find(option => option.wf_string === condition.field);
                  const label = [name, 'group', blockIndex + 1, 'condition', rowIndex + 1].join(' ');
                  return (
                    <div key={rowIndex} className="space-y-2">
                      {rowIndex > 0 && <p className="text-xs font-semibold text-blue-400">AND</p>}
                      <div className="grid grid-cols-[minmax(0,1fr)_44px] items-end gap-2 min-[400px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px] md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1.4fr)_44px] md:gap-3">
                        <div className="col-span-2 min-w-0 min-[400px]:col-span-1">
                          <p className="mb-2 text-[10px] font-bold uppercase text-slate-500">Selector</p>
                          <Select value={condition.field} onValueChange={value => {
                            if (value && value !== condition.field) update(blockIndex, rowIndex, newCondition(value));
                          }}>
                            <SelectTrigger aria-label={label + ' selector'} className="h-11 w-full">
                              {field?.ui_string ?? 'Select a field'}
                            </SelectTrigger>
                            <SelectPortal><SelectContent>{fields.map(option => (
                              <SelectItem key={option.wf_string} value={option.wf_string}>{option.ui_string}</SelectItem>
                            ))}</SelectContent></SelectPortal>
                          </Select>
                        </div>
                        <div className="min-w-0">
                          <p className="mb-2 text-[10px] font-bold uppercase text-slate-500">Operator</p>
                          <Select value={condition.operator} onValueChange={value => {
                            if (value && value !== condition.operator) update(blockIndex, rowIndex, { ...condition, operator: value, value: '' });
                          }}>
                            <SelectTrigger aria-label={label + ' operator'} className="h-11 w-full">
                              {OPERATORS.find(operator => operator.id === condition.operator)?.label ?? 'Select an operator'}
                            </SelectTrigger>
                            <SelectPortal><SelectContent>{getOperatorsForField(condition.field).map(operator => (
                              <SelectItem key={operator.ui_string} value={operator.ui_string}>
                                {OPERATORS.find(option => option.id === operator.ui_string)?.label ?? operator.ui_string}
                              </SelectItem>
                            ))}</SelectContent></SelectPortal>
                          </Select>
                        </div>
                        <div className="col-span-full min-w-0 min-[400px]:row-start-2 md:col-span-1 md:row-start-auto">
                          <p className="mb-2 text-[10px] font-bold uppercase text-slate-500">Value</p>
                          {field && <ValueInput {...metadata} fieldDef={field} operator={condition.operator} value={condition.value}
                            label={label + ' value'} onChange={value => update(blockIndex, rowIndex, { ...condition, value })}
                            onToggle={option => {
                              const selected = Array.isArray(condition.value) ? condition.value : [];
                              const value = selected.includes(option) ? selected.filter(item => item !== option) : [...selected, option];
                              update(blockIndex, rowIndex, { ...condition, value });
                            }} />}
                        </div>
                        <button type="button" onClick={() => remove(blockIndex, rowIndex)} aria-label={'Remove ' + label.toLowerCase()}
                          className="flex size-11 items-center justify-center rounded-xl border border-white/5 bg-white/5 text-slate-500 hover:bg-red-500/10 hover:text-red-500">
                          <Trash2 className="size-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                <button type="button" className="flex items-center gap-2 text-xs font-semibold text-blue-400 hover:text-blue-300"
                  onClick={() => onBlocksChange(blocks.map((group, index) => index === blockIndex
                    ? { conditions: [...group.conditions, newCondition()] } : group))}>
                  <Plus className="size-4" /> And Condition
                </button>
              </div>
            </div>
          ))}
          <button type="button" disabled={!fields.length} aria-label={'Add ' + section + ' condition group'}
            onClick={() => onBlocksChange([...blocks, { conditions: [newCondition()] }])}
            className="flex w-full items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-white/5 p-4 text-xs font-bold text-slate-400 transition-colors hover:border-[#f38020]/30 hover:text-[#f38020] disabled:opacity-50">
            <Plus className="size-4" /> {blocks.length ? 'Add OR Block' : 'Add Condition'}
          </button>
        </>
      )}
    </section>
  );
}

function submittedExpression(name: string, blocks: WirefilterBlock[], draft: ExpressionDraft) {
  if (draft.advanced) {
    if (!draft.raw?.trim()) throw new Error('Enter the ' + name.toLowerCase() + ' Wirefilter expression.');
    return draft.raw;
  }
  try { return stringifyWirefilter(blocks); } catch (error) {
    throw new Error(name + '. ' + (error instanceof Error ? error.message : 'Complete the expression.'));
  }
}


function initialExpression(source: FirewallPolicy | undefined, section: ExpressionSection) {
  const raw = source?.[section] ?? '';
  const blocks = source ? loadWirefilterBlocks(raw, getSelectors(source.type, section)) : [];
  return { blocks: blocks ?? [], draft: { advanced: !blocks, raw } };
}

export default function GatewayPolicyEditor({ source, mode = 'create' }: { source?: FirewallPolicy; mode?: 'create' | 'edit' | 'clone' }) {
  const router = useRouter();
  const [categories, setCategories] = useState<FirewallContentCategory[]>([]);
  const [lists, setLists] = useState<ReusableList[]>([]);
  const [httpResponses, setHttpResponses] = useState<{ label: string; value: string }[]>([]);
  const [dlpFileTypes, setDlpFileTypes] = useState<Record<string, { name: string; category: string; type: string }>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Form State
  const [name, setName] = useState(source ? source.name + (mode === 'clone' ? ' (copy)' : '') : '');
  const [description, setDescription] = useState(source?.description ?? '');
  const [type, setType] = useState<FirewallPolicy['type']>(source?.type ?? 'DNS');
  const [action, setAction] = useState(source?.action ?? 'BLOCK');

  // Logical Building State
  const [initial] = useState(() => ({ traffic: initialExpression(source, 'traffic'), identity: initialExpression(source, 'identity') }));
  const [trafficBlocks, setTrafficBlocks] = useState(initial.traffic.blocks);
  const [identityBlocks, setIdentityBlocks] = useState(initial.identity.blocks);
  const [trafficDraft, setTrafficDraft] = useState<ExpressionDraft>(initial.traffic.draft);
  const [identityDraft, setIdentityDraft] = useState<ExpressionDraft>(initial.identity.draft);
  const [review, setReview] = useState<FirewallPolicyChanges>();

  // Traffic type change warning state
  const [pendingType, setPendingType] = useState<FirewallPolicy['type'] | null>(null);

  // Derived filtered data
  const trafficSelectors = useMemo(() => getSelectors(type, 'traffic'), [type]);
  const identitySelectors = useMemo(() => getSelectors(type, 'identity'), [type]);
  const availableActions = useMemo(() => getActionsForLayer(type), [type]);

  // Rule Settings
  const blockPage = source?.rule_settings?.block_page;
  const [blockPageEnabled, setBlockPageEnabled] = useState(!!source?.rule_settings?.block_page_enabled);
  const [blockPageURI, setBlockPageURI] = useState(blockPage?.target_uri ?? '');
  const [notificationsEnabled, setNotificationsEnabled] = useState(!!source?.rule_settings?.notification_settings?.enabled);
  const title = mode === 'edit' ? 'Edit Gateway Policy' : mode === 'clone' ? 'Clone Gateway Policy' : 'Create Gateway Policy';
  const backTo = source ? '/firewall/' + encodeURIComponent(source.id) : '/firewall';

  useEffect(() => {
    let active = true;
    Promise.allSettled([getFirewallCategories(), getGatewayLists(), getGatewayUiOptions(), getDlpFileTypes()]).then(([categories, lists, ui, files]) => {
      if (!active) return;
      if (categories.status === 'fulfilled' && categories.value.data.success) setCategories(categories.value.data.result ?? []);
      if (lists.status === 'fulfilled' && lists.value.data.success) setLists(lists.value.data.result ?? []);
      if (ui.status === 'fulfilled' && ui.value.data.success) setHttpResponses(ui.value.data.result?.http_responses ?? []);
      if (files.status === 'fulfilled' && files.value.data.success) setDlpFileTypes(files.value.data.result?.filetypes ?? {});
      setLoading(false);
    });
    return () => { active = false; };
  }, []);

  // Apply pending traffic type change — clears all blocks
  const applyTypeChange = (newType: FirewallPolicy['type']) => {
    setType(newType);
    setTrafficBlocks([]);
    setIdentityBlocks([]);
    setTrafficDraft({ advanced: false });
    setIdentityDraft({ advanced: false });
    if (!getActionsForLayer(newType).some(option => option.wf_string.toUpperCase() === action.toUpperCase())) setAction('BLOCK');
    setPendingType(null);
  };

  // Request type change — shows warning if conditions exist
  const requestTypeChange = (newType: FirewallPolicy['type']) => {
    if (newType === type) return;
    const hasConditions = trafficBlocks.length > 0 || identityBlocks.length > 0 || !!trafficDraft.raw || !!identityDraft.raw;
    if (hasConditions) {
      setPendingType(newType);
    } else {
      applyTypeChange(newType);
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast.error('Enter a Gateway rule name.');
      return;
    }

    if (source) {
      try {
        const changes: FirewallPolicyChanges = {};
        if (mode === 'clone' || name.trim() !== source.name) changes.name = name.trim();
        if (description !== (source.description ?? '')) changes.description = description;
        if (action !== source.action) changes.action = action;
        if (trafficDraft.edited || trafficBlocks !== initial.traffic.blocks) changes.traffic = submittedExpression('Traffic', trafficBlocks, trafficDraft);
        if (identityDraft.edited || identityBlocks !== initial.identity.blocks) changes.identity = submittedExpression('Identity', identityBlocks, identityDraft);
        if (changes.traffic === (source.traffic ?? '')) delete changes.traffic;
        if (changes.identity === (source.identity ?? '')) delete changes.identity;
        if (blockPageEnabled !== !!source.rule_settings?.block_page_enabled || blockPageURI !== (blockPage?.target_uri ?? '')) {
          changes.blockPage = { enabled: blockPageEnabled, ...(blockPageURI !== (blockPage?.target_uri ?? '') && { url: blockPageURI }) };
        }
        if (notificationsEnabled !== !!source.rule_settings?.notification_settings?.enabled) changes.notificationsEnabled = notificationsEnabled;
        if (!Object.keys(changes).length) { toast.error('Change at least one field before saving.'); return; }
        if (changes.traffic === '' || changes.identity === '') throw new Error('Enter a Wirefilter expression before replacing a Gateway condition.');
        setReview(changes);
      } catch (error) {
        toast.failure(error, 'Complete every Gateway condition before review.');
      }
      return;
    }

    let payload: CreateFirewallPolicyData;
    try {
      payload = {
        name: name.trim(), description, type, action, enabled: true,
        traffic: submittedExpression('Traffic', trafficBlocks, trafficDraft),
        identity: submittedExpression('Identity', identityBlocks, identityDraft),
        ...(blockPageEnabled || notificationsEnabled ? { rule_settings: {
          ...(blockPageEnabled && { block_page_enabled: true, block_page: { target_uri: blockPageURI } }),
          ...(notificationsEnabled && { notification_settings: { enabled: true } }),
        } } : {}),
      };
    } catch (error) {
      toast.failure(error, 'Complete every Gateway condition before saving.');
      return;
    }

    setSubmitting(true);
    try {
      const { data } = await createFirewallPolicy(payload);
      if (!data.success || !data.result?.id) throw new Error(data.message || 'Could not create the Gateway rule.');
      toast.success('Gateway rule created.');
      router.push('/firewall/' + encodeURIComponent(data.result.id));
    } catch (error) {
      toast.failure(error, 'Could not create the Gateway rule.');
    } finally {
      setSubmitting(false);
    }
  };

  async function saveReviewedRule() {
    if (!source?.revision || !review || submitting) return;
    setSubmitting(true);
    try {
      const save = mode === 'clone' ? cloneFirewallPolicy : updateFirewallPolicy;
      const { data } = await save(source.id, { revision: source.revision, changes: review });
      if (!data.success || !data.result?.id) throw new Error(data.message || 'Could not save the Gateway rule.');
      toast.success(mode === 'clone' ? 'Disabled Gateway rule created.' : 'Gateway rule updated.');
      setReview(undefined);
      router.push('/firewall/' + encodeURIComponent(data.result.id));
    } catch (error) {
      toast.failure(error, 'Could not save the Gateway rule.');
    } finally {
      setSubmitting(false);
    }
  }


  if (loading) return (
    <AppLayout>
      <div className="flex flex-col items-center justify-center h-[70vh] space-y-4">
        <div className="w-12 h-12 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
        <p className="text-slate-500 text-sm animate-pulse tracking-widest uppercase font-bold">Initializing Policy Builder</p>
      </div>
    </AppLayout>
  );

  return (
    <AppLayout>
      <div className="mb-8 animate-in fade-in duration-700">
        <button
          onClick={() => router.push(backTo)}
          className="flex items-center gap-2 text-slate-500 hover:text-white transition-all text-xs font-bold uppercase tracking-widest mb-6 group"
        >
          <ChevronLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
          {source ? 'Back to Rule' : 'Back to Policies'}
        </button>

        <div className="flex justify-between items-end pb-8 border-b border-white/5">
          <div className="space-y-4">
            <h1 className="text-4xl font-extrabold text-white tracking-tight">{title}</h1>
            <p className="text-slate-400 text-lg font-medium max-w-2xl">
              Configure unified security rules across your organization&apos;s traffic layers.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start pb-20">
        {/* Left Column: Scope (Conditions) */}
        <div className="min-w-0 space-y-8 animate-in slide-in-from-left-4 duration-700 sm:space-y-12 lg:col-span-8">
          {/* Basic Info */}
          <section className="glass-panel border-white/10 p-4 sm:p-8">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
                <Info className="w-4 h-4 text-emerald-400" />
              </div>
              <h3 className="text-xl font-bold text-white tracking-tight">Policy Identity</h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-2">
                <label htmlFor="gateway-policy-name" className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Policy Name</label>
                <input
                  type="text"
                  id="gateway-policy-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="input-glass text-white h-12"
                  placeholder="e.g., Global Malware Block"
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="gateway-policy-description" className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Description</label>
                <input
                  type="text"
                  id="gateway-policy-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="input-glass h-12"
                  placeholder="Optional context for other admins"
                />
              </div>
            </div>
          </section>

          {/* Scope Builder */}
          <section className="space-y-8">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-[#f38020]/10 flex items-center justify-center border border-[#f38020]/20">
                <span className="text-xs font-black text-[#f38020]">IF</span>
              </div>
              <h3 className="text-xl font-bold text-white tracking-tight">Conditions (Scope)</h3>
              <div className="h-px flex-1 bg-gradient-to-r from-white/10 to-transparent ml-4" />
            </div>

            {/* Traffic Type Selector */}
            <div className="glass-panel border-white/10 p-4 sm:p-8">
              <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-4">If traffic type is...</label>
              <div className="grid grid-cols-3 gap-2 sm:gap-4">
                {([
                  { id: 'DNS', icon: Globe, label: 'DNS', color: 'text-blue-400' },
                  { id: 'NETWORK', icon: Activity, label: 'Network', color: 'text-orange-400' },
                  { id: 'HTTP', icon: Shield, label: 'HTTP', color: 'text-purple-400' }
                ] as const).map((item) => (
                  <button
                    key={item.id}
                    disabled={!!source}
                    onClick={() => requestTypeChange(item.id)}
                    className={`group flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 p-2 text-xs transition-all sm:flex-row sm:gap-3 sm:rounded-2xl sm:p-4 sm:text-base ${type === item.id
                        ? 'bg-white/10 border-[#f38020] shadow-[0_0_20px_rgba(243,128,32,0.1)]'
                        : 'bg-white/5 border-white/5 hover:bg-white/10'
                      }`}
                  >
                    <item.icon className={`w-5 h-5 ${type === item.id ? item.color : 'text-slate-500'}`} />
                    <span className={`font-bold ${type === item.id ? 'text-white' : 'text-slate-500'}`}>{item.label}</span>
                  </button>
                ))}
              </div>

              {/* Inline warning when a type change is pending */}
              {pendingType && (
                <div className="mt-5 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-sm font-bold text-amber-300">Switch traffic type?</p>
                      <p className="text-[11px] text-amber-400/80 mt-1 leading-relaxed">
                        Switching to <span className="font-black">{pendingType}</span> will clear all
                        existing traffic and identity conditions — this cannot be undone.
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 mt-3 justify-end">
                    <button
                      onClick={() => setPendingType(null)}
                      className="px-4 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-widest text-slate-400 hover:text-white bg-white/5 hover:bg-white/10 transition-colors"
                    >
                      Keep current
                    </button>
                    <button
                      onClick={() => applyTypeChange(pendingType)}
                      className="px-4 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-widest text-white bg-amber-500 hover:bg-amber-400 transition-colors"
                    >
                      Yes, switch &amp; clear
                    </button>
                  </div>
                </div>
              )}
            </div>

            <ExpressionSectionEditor section="traffic" fields={trafficSelectors} blocks={trafficBlocks} draft={trafficDraft}
              savedRule={!!source} metadata={{ lists, categories, httpResponses, dlpFileTypes }} onBlocksChange={setTrafficBlocks} onDraftChange={setTrafficDraft} />
            <ExpressionSectionEditor section="identity" fields={identitySelectors} blocks={identityBlocks} draft={identityDraft}
              savedRule={!!source} metadata={{ lists, categories, httpResponses, dlpFileTypes }} onBlocksChange={setIdentityBlocks} onDraftChange={setIdentityDraft} />

          </section>
        </div>

        {/* Right Column: Actions & Settings */}
        <div className="min-w-0 space-y-8 lg:col-span-4">
          <section>
            <div className="flex items-center gap-3 mb-6 text-emerald-400">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
                <ArrowRight className="w-4 h-4" />
              </div>
              <h3 className="text-xl font-bold text-white tracking-tight">Actions &amp; Settings</h3>
            </div>

            <div className="glass-panel space-y-8 border-emerald-500/10 p-4 sm:p-8">
              {/* Action Selection */}
              <div className="space-y-4">
                <label className="text-[10px] font-black text-slate-500 uppercase tracking-[0.2em] block pl-1">Primary Enforcement</label>
                <div className="space-y-2">
                  <Select
                    value={action.toUpperCase()}
                    onValueChange={(val) => setAction(val || '')}
                  >
                    <SelectTrigger className="w-full h-14 bg-black/40 border-white/5 hover:border-[#f38020]/30 rounded-2xl">
                      <div className="flex items-center gap-3">
                        <Lock className="w-4 h-4 text-[#f38020]" />
                        <span className="font-black uppercase tracking-widest text-sm text-white">
                          {availableActions.find(a => a.wf_string.toUpperCase() === action.toUpperCase())?.ui_string || action}
                        </span>
                      </div>
                    </SelectTrigger>
                    <SelectPortal>
                      <SelectContent>
                        {availableActions.map(a => (
                          <SelectItem key={a.wf_string} value={a.wf_string.toUpperCase()}>
                            {a.ui_string}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </SelectPortal>
                  </Select>
                </div>
              </div>

              {/* Enhanced Settings */}
              <div className="space-y-6 pt-6 border-t border-white/5">
                <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest">Logic Enhancements</h4>

                <div className="space-y-5">
                  {/* Block Page Toggle */}
                  <div className="flex flex-col gap-4">
                    <div className="flex items-start gap-4">
                      <div className="flex-1">
                        <div className="flex justify-between items-center mb-1">
                          <span className="text-sm font-bold text-white">Custom Block Page</span>
                          <button
                            onClick={() => setBlockPageEnabled(!blockPageEnabled)}
                            className={`w-10 h-5 rounded-full transition-colors relative ${blockPageEnabled ? 'bg-emerald-500' : 'bg-white/10'}`}
                          >
                            <div className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${blockPageEnabled ? 'left-6' : 'left-1'}`} />
                          </button>
                        </div>
                        <p className="text-[10px] text-slate-500 leading-relaxed italic">Redirect users to a tailored restricted page when blocked.</p>
                      </div>
                    </div>

                    {blockPageEnabled && (
                      <div className="animate-in slide-in-from-top-2 duration-300">
                        <input
                          type="text"
                          value={blockPageURI}
                          onChange={(e) => setBlockPageURI(e.target.value)}
                          className="input-glass text-xs h-10 border-emerald-500/20"
                          placeholder="https://your-org.com/blocked"
                        />
                      </div>
                    )}
                  </div>

                  {/* Notification Toggle */}
                  <div className="flex items-start gap-4">
                    <div className="flex-1">
                      <div className="flex justify-between items-center mb-1">
                        <span className="text-sm font-bold text-white">One Client Alerts</span>
                        <button
                          onClick={() => setNotificationsEnabled(!notificationsEnabled)}
                          className={`w-10 h-5 rounded-full transition-colors relative ${notificationsEnabled ? 'bg-emerald-500' : 'bg-white/10'}`}
                        >
                          <div className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${notificationsEnabled ? 'left-6' : 'left-1'}`} />
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-500 leading-relaxed italic">Notify users via the Cloudflare One Client app.</p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Submit Section */}
              <div className="pt-8 space-y-3">
                <button
                  disabled={submitting || !name}
                  onClick={handleSubmit}
                  className="btn-orange w-full h-14 rounded-2xl font-black uppercase tracking-widest shadow-[0_10px_30px_rgba(243,128,32,0.2)] disabled:opacity-50"
                >
                  {submitting ? (
                    <div className="flex items-center gap-2">
                      <div className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" />
                      <span>Deploying...</span>
                    </div>
                  ) : source ? 'Review Rule' : 'Deploy Gateway Policy'}
                </button>
                <button
                  onClick={() => router.push(backTo)}
                  className="w-full h-12 text-slate-500 hover:text-white transition-colors text-[10px] font-black uppercase tracking-[0.2em]"
                >
                  Cancel
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
      {source && review && (
        <Modal isOpen title={mode === 'clone' ? 'Review disabled clone' : 'Review Gateway rule changes'} maxWidth="xl"
          onClose={() => { if (!submitting) setReview(undefined); }} footer={
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" className="btn-ghost" disabled={submitting} onClick={() => setReview(undefined)}>Back to editing</button>
              <button type="button" className="btn-orange" disabled={submitting} onClick={saveReviewedRule}>
                {submitting ? 'Saving…' : mode === 'clone' ? 'Create disabled rule' : 'Save changes'}
              </button>
            </div>
          }>
          <div className="max-h-[55vh] space-y-4 overflow-auto" aria-label="Gateway rule review">
            <p className="text-sm text-slate-300">{source.type} policy · {mode === 'clone' ? 'Disabled · Cloudflare assigns precedence' : (source.enabled ? 'Enabled' : 'Disabled') + ' · Precedence ' + source.precedence}</p>
            <dl className="space-y-3 text-sm">
              <ReviewValue label="Name" value={review.name ?? source.name} />
              {(mode === 'clone' || review.description !== undefined) && <ReviewValue label="Description" value={review.description ?? source.description} />}
              <ReviewValue label="Action" value={review.action ?? source.action} />
              <ReviewValue label="Traffic Wirefilter" value={review.traffic ?? source.traffic} />
              <ReviewValue label="Identity Wirefilter" value={review.identity ?? source.identity} />
              {source.device_posture && <ReviewValue label="Device posture" value={source.device_posture} />}
              {(review.blockPage || mode === 'clone') && <ReviewValue label="Custom block page" value={(review.blockPage?.enabled ?? blockPageEnabled) ? review.blockPage?.url || blockPageURI || 'Enabled' : 'Disabled'} />}
              {(review.notificationsEnabled !== undefined || mode === 'clone') && <ReviewValue label="One Client alerts" value={(review.notificationsEnabled ?? notificationsEnabled) ? 'Enabled' : 'Disabled'} />}
              {source.schedule && <ReviewValue label="Schedule" value={JSON.stringify(source.schedule)} />}
              {source.expiration && <ReviewValue label="Expiration" value={source.expiration.expires_at} />}
            </dl>
          </div>
        </Modal>
      )}
    </AppLayout>
  );
}

function ReviewValue({ label, value }: { label: string; value?: string }) {
  return <div className="rounded-lg border border-white/10 p-3">
    <dt className="font-semibold text-white">{label}</dt>
    <dd className="mt-1 whitespace-pre-wrap break-words text-slate-300">{value || 'None'}</dd>
  </div>;
}

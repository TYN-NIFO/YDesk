'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import CategoryChip from './CategoryChip';
import { groupByCategory } from '@/lib/listCategories';

type Option = { _id: string; name: string; code?: string | null; active?: boolean };

const optionText = (item: Option) => `${item.name}${item.code ? ` (${item.code})` : ''}${item.active === false ? ' (inactive)' : ''}`;

// A dropdown for projects and activities. Every row starts with a small coloured chip naming its category
// (TYN, Yzone, CP...), the list always opens downward, and typing narrows it down.
export default function CategorySelect({ id, value, onChange, items, placeholder, emptyLabel, disabled = false }: {
  id: string; value: string; onChange: (value: string) => void; items: Option[];
  placeholder: string; emptyLabel?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();

  const ordered = useMemo(() => groupByCategory(items).flatMap(group => group.items), [items]);
  const selected = ordered.find(item => item._id === value);
  const rows = useMemo<Option[]>(() => {
    const text = query.trim().toLowerCase();
    const matches = text ? ordered.filter(item => `${item.name} ${item.code || ''}`.toLowerCase().includes(text)) : ordered;
    return emptyLabel !== undefined && !text ? [{ _id: '', name: emptyLabel }, ...matches] : matches;
  }, [ordered, query, emptyLabel]);

  const openList = () => {
    setQuery('');
    setActive(Math.max(0, (emptyLabel !== undefined ? [{ _id: '' }, ...ordered] : ordered).findIndex(item => item._id === value)));
    setOpen(true);
  };
  const choose = (next: string) => { onChange(next); setOpen(false); button.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    popup.current?.scrollIntoView({ block: 'nearest' });
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  useEffect(() => { if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [active, open, listId]);
  useEffect(() => { setActive(0); }, [query]);

  const onSearchKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, rows.length - 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)); }
    else if (event.key === 'Enter') { event.preventDefault(); if (rows[active]) choose(rows[active]._id); }
    else if (event.key === 'Escape') { event.preventDefault(); event.nativeEvent.stopImmediatePropagation(); setOpen(false); button.current?.focus(); } // do not close the dialog behind it
    else if (event.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={root} className="relative">
      <button ref={button} type="button" id={id} className="ui-control flex items-center justify-between gap-2 text-left" disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); openList(); } }}>
        <span className="flex min-w-0 items-center gap-2">
          {selected ? <><CategoryChip item={selected} /><span className="truncate">{optionText(selected)}</span></>
            : <span className="truncate text-gray-500">{value === '' && emptyLabel !== undefined ? emptyLabel : placeholder}</span>}
        </span>
        <ChevronDown size={16} className="shrink-0 text-gray-500" aria-hidden="true" />
      </button>
      {open && (
        <div ref={popup} className="absolute left-0 right-0 top-full z-50 mt-1 rounded-lg border border-gray-200 bg-white shadow-lg">
          <div className="flex items-center gap-2 border-b border-gray-100 px-3 py-2">
            <Search size={14} className="text-gray-400" aria-hidden="true" />
            <input ref={search} role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={rows.length ? `${listId}-${active}` : undefined} aria-label="Search the list"
              className="w-full bg-transparent text-sm outline-none" placeholder="Type to search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onSearchKey} />
          </div>
          <ul id={listId} role="listbox" className="max-h-56 overflow-y-auto py-1">
            {rows.length === 0 ? <li className="px-3 py-2 text-sm text-gray-500">Nothing matches</li> : rows.map((item, index) => (
              <li key={item._id || 'none'} id={`${listId}-${index}`} role="option" aria-selected={item._id === value}
                onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(item._id)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-gray-900 ${index === active ? 'bg-gray-100' : ''} ${item._id === value ? 'font-semibold' : ''}`}>
                {item._id ? <CategoryChip item={item} className="min-w-[4.75rem] justify-center" /> : <span className="min-w-[4.75rem]" />}
                <span className="min-w-0 truncate">{item._id ? optionText(item) : item.name}</span>
              </li>))}
          </ul>
        </div>)}
    </div>
  );
}

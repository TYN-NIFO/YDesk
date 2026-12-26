'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import CategoryChip from './CategoryChip';
import { groupByCategory } from '@/lib/listCategories';

type Option = { _id: string; name: string; code?: string | null; active?: boolean };

const optionText = (item: Option) => `${item.name}${item.code ? ` (${item.code})` : ''}${item.active === false ? ' (inactive)' : ''}`;

// A dropdown for projects and activities. Every row starts with a small coloured chip naming its category
// (TYN, Yzone, CP...), the list always opens downward, and typing narrows it down.
export default function CategorySelect({ id, value, onChange, items, placeholder, emptyLabel, disabled = false, grid = false, label }: {
  id: string; value: string; onChange: (value: string) => void; items: Option[];
  placeholder: string; emptyLabel?: string; disabled?: boolean;
  // Accessible name when there is no visible <label> (e.g. a sheet cell); the chosen item is read after it.
  label?: string;
  // grid: for a spreadsheet cell - no box of its own, the full name wraps instead of being cut off, and the list is wide.
  grid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ top: number; left: number; room: number } | null>(null);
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
    if (grid && button.current) {
      const box = button.current.getBoundingClientRect();
      setPlace({ top: box.bottom + 2, left: Math.max(8, Math.min(box.left, window.innerWidth - 348)), room: Math.max(140, window.innerHeight - box.bottom - 16) });
    }
    setQuery('');
    setActive(Math.max(0, (emptyLabel !== undefined ? [{ _id: '' }, ...ordered] : ordered).findIndex(item => item._id === value)));
    setOpen(true);
  };
  const choose = (next: string) => { onChange(next); setOpen(false); button.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    // Focusing or scrolling must never move the page or dialog: that is what used to close the list the moment it opened.
    search.current?.focus({ preventScroll: true });
    if (!grid) popup.current?.scrollIntoView({ block: 'nearest' });
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    // A list drawn at screen level would be left behind if its cell moved (the page or dialog scrolled), so close it
    // then. Scrolling inside the list itself, or anything that does not move the cell, leaves it open.
    const anchor = button.current?.getBoundingClientRect();
    const scrolled = (event: Event) => {
      if (!grid || !anchor || popup.current?.contains(event.target as Node)) return;
      const now = button.current?.getBoundingClientRect();
      if (!now || Math.abs(now.top - anchor.top) > 3 || Math.abs(now.left - anchor.left) > 3) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    if (grid) { window.addEventListener('scroll', scrolled, true); window.addEventListener('resize', scrolled); }
    return () => { document.removeEventListener('mousedown', outside); if (grid) { window.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', scrolled); } };
  }, [open, grid]);
  // Keep the highlighted row visible by scrolling only the list, never the page or dialog behind it.
  useEffect(() => {
    if (!open) return;
    const item = document.getElementById(`${listId}-${active}`);
    const list = item?.parentElement;
    if (!item || !list) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [active, open, listId]);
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
      <button ref={button} type="button" id={id} title={grid && selected ? optionText(selected) : undefined}
        className={grid ? 'flex min-h-[2.5rem] w-full items-start justify-between gap-1 bg-transparent px-2 py-2 text-left text-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500 disabled:cursor-not-allowed disabled:text-gray-400' : 'ui-control flex items-center justify-between gap-2 text-left'} disabled={disabled}
        aria-label={label ? (selected ? `${label}: ${optionText(selected)}` : label) : undefined}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); openList(); } }}>
        <span className={`flex min-w-0 gap-2 ${grid ? 'flex-wrap items-start' : 'items-center'}`}>
          {selected ? <><CategoryChip item={selected} /><span className={grid ? 'min-w-0 break-words' : 'truncate'}>{optionText(selected)}</span></>
            : <span className={grid ? 'text-gray-400' : 'truncate text-gray-500'}>{value === '' && emptyLabel !== undefined ? emptyLabel : placeholder}</span>}
        </span>
        <ChevronDown size={grid ? 14 : 16} className={`shrink-0 text-gray-500 ${grid ? 'mt-0.5' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div ref={popup} className={grid ? 'z-[100] rounded-lg border border-gray-200 bg-white shadow-lg' : 'absolute left-0 right-0 top-full z-50 mt-1 rounded-lg border border-gray-200 bg-white shadow-lg'}
          style={grid && place ? { position: 'fixed', top: place.top, left: place.left, width: 'max-content', minWidth: 320, maxWidth: 'min(480px, calc(100vw - 16px))' } : undefined}>
          <div className="flex items-center gap-2 border-b border-gray-100 px-3 py-2">
            <Search size={14} className="text-gray-400" aria-hidden="true" />
            <input ref={search} role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={rows.length ? `${listId}-${active}` : undefined} aria-label="Search the list"
              className="w-full bg-transparent text-sm outline-none" placeholder="Type to search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onSearchKey} />
          </div>
          <ul id={listId} role="listbox" className="relative max-h-56 overflow-y-auto py-1" style={grid && place ? { maxHeight: Math.min(320, place.room) } : undefined}>
            {rows.length === 0 ? <li className="px-3 py-2 text-sm text-gray-500">Nothing matches</li> : rows.map((item, index) => (
              <li key={item._id || 'none'} id={`${listId}-${index}`} role="option" aria-selected={item._id === value}
                onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(item._id)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-gray-900 ${index === active ? 'bg-gray-100' : ''} ${item._id === value ? 'font-semibold' : ''}`}>
                {item._id ? <CategoryChip item={item} className="min-w-[4.75rem] justify-center" /> : <span className="min-w-[4.75rem]" />}
                <span className={`min-w-0 ${grid ? 'break-words' : 'truncate'}`}>{item._id ? optionText(item) : item.name}</span>
              </li>))}
          </ul>
        </div>)}
    </div>
  );
}
